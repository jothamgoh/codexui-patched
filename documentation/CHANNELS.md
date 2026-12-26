# Channels

Channels come from Claude Duet: each topic gets its own place for messages,
tasks and files. A channel has a name, an icon, a colour, a purpose ("What
should Claude know about this channel?") and a folder. **Everything** is the
main channel and always exists.

A channel is a chat that knows the channel's purpose and coordinates the
topic's work. It answers quick questions itself, starts a task for real
work the user asks for, sends follow-ups about a started task to that task's
chat, and suggests work nobody asked for. Ordinary chats are not channels and
work as before.

## In the app

On a phone, the Chat tab shows the current channel's chat; the channel's name
in the header, or ☰, opens the channels drawer, drawn as Duet's tree:
Everything on top ("Your main channel"), each other channel under it on a thin
└ line with its purpose, and New channel below them. A dot marks a channel
where something needs the user (the attention colour) or that has news (Duet's
orange), counting each task and card in the one channel it lives in, so
Everything isn't marked again for a channel under it. New channel (icon and
colour, name, purpose and folder) makes one under Everything, which the sheet
says, in Everything's folder until another is picked. Each channel's ⋯ edits it
or deletes it; deleting one moves its tasks up to Everything. Tasks shows the current channel's tasks
and the cards its chat and its tasks' chats posted; Everything shows them all,
as Duet's "All channels": one list in the order that matters, each task or
card from another channel ending its line with that channel ("#holiday-plans").
The list's title is the channel filter, beside search. Every task and card has
one state (`src/utils/taskStates.ts`), and the list folds into groups by it,
under small headers with their counts ("Needs input · 1"), an empty group left
out. Needs input (questions, OKs and decision cards, then what failed), Ready
for review (results and review cards, then notes), To do (the user's to-dos due
within a week, overdue, undated, or added today), In progress (Working, Paused
at a usage limit, Queued, then Idle) and Suggested start open; Later (to-dos due
further out, and anything put off with Not yet, under month labels), Repeating
(repeats between runs) and Resolved start folded. With nothing needing input or
review and no to-do due today, the list says "Nothing needs you now" above the
groups. The device remembers which groups the user left open, the same in every
channel (one that folded the old Important group opens with the four that
replaced it folded), and search looks through every group, comments included,
showing its matches unfolded. The composer at the foot takes a task in
the user's words: sending it adds the task and starts it at once
(`POST /codex-api/todos/start`), and "Add to my list" keeps it as their own
to-do.
On a wide screen the sidebar shows the same tree, compact, above Tasks and the
chats.
When a channel cannot open its chat, for example while Claude is signed out,
the Chat tab says why in the server's words and offers Chats (on a wide
screen, a new chat) and Try again.

A channel's chat lives under its channel: the chat list never shows it, and
opening it, or a link to it, opens the channel. A started task's own chat lives
in its task the same way: Chats leaves it out (a chat that works on a task among
its other work stays, as Jo's own), a link to it opens the task's page with the
conversation, search still finds it, and deleting the task sends it to Archive.

A started task's page, as in Duet, opens with the task's brief (title, note,
steps, decisions and updates, resources, what it made), and its chat goes on
below. The title and note read as text, with Edit (a pencil) turning them into
fields with their mics until Done. The message that carried the brief into the chat (the chat's first,
found by the task's chat and its first reply, never by its words) stays out of
the feed there, behind "What Claude was asked"; the same chat opened from Chats
shows it as a small "Task brief" marker. A channel's chat and a task's own chat
are Duet's conversations: each of Claude's replies sits in a grey card that
hugs its words (`ThreadConversation`'s `look`, keyed on `isCalmChat`), and the
composer is the calm one, with the model and effort in its + sheet. A coding
chat keeps the bare session look and its chips. In a task's own chat a changes
card whose files all show as Made cards folds into the reply's work log. A
conversation shows a work line only for real work, as Duet does: a reply that
only looked at or updated tasks, checked or read channels, or posted a card has
none; one other step names what it did ("Searched Gmail · 6s"); more read
"Worked for 1m 5s · 4 steps", as a coding chat's lines always do
(`segmentSummary` in `src/components/content/chat/workLog.ts`). A reply that
also wrote along the way keeps its full line, so those words stay one tap away.

## The channel's chat

Opening a channel calls `POST /codex-api/channels/<id>/chat`. The first call
makes the channel's chat; later calls return the same chat until it is
archived or deleted, when the next call makes a new one. Two calls at once
make one chat.

- It starts on the model new work runs on (see [Which model runs new
  work](#which-model-runs-new-work)): until Jo picks one, a Claude chat on the
  default model (the configured default when it is a Claude model, else
  Claude's default). It starts in the channel's folder and is named after the
  channel.
- When that model's agent can't start a chat, the call answers 503 with a
  message for the page, such as "Claude isn't signed in on this computer."
- Renaming a channel renames its chat. A new folder applies to chats started
  later; an existing chat keeps the folder it started in.

The chat's instructions are its system prompt: who it is, the channel's name
and purpose, how it coordinates the work, and how it writes for a phone, in
the voice [WRITING.md](WRITING.md) sets out. A channel's feed shows task
results and questions, not chatter: the chat never restates a task's note,
whose card already shows the task's reply, and when it has nothing to add it
replies with only `NO_REPLY`, which no screen shows and which alerts nobody
and marks nothing unread (see [Task follow-ups](INBOX.md#task-follow-ups)).
Silence is only for those notes: every message from the user gets an answer,
and one that looks meant for another chat gets a reply saying so and offering
to pass it on. Everything's chat is also told
that every other channel sits under it: it answers quick things itself, hands
a topic that has its own channel to that channel and says so in one line ("I've
handed this to holiday plans."), and suggests a channel for a new topic that
keeps coming back. Every other channel's chat is told: "You're part of
Everything, the user's main channel. Everything can read your tasks and recent
replies, and may hand you work", a task it then follows, or a `[From channel
“Everything”]` message it acts on as the user's ask (by Everything's name, if
it was renamed). The instructions open by naming the agent that runs the chat
("You are Claude in the user's CodexUI channel …"). The Claude backend reads
them at the start of every reply. When the name or purpose changes, the next
reply starts a new Claude Code process with the new prompt. No chat's prompt is
recorded in its session (`snapshot: false`), so the change applies to a resumed
chat too. A channel's chat on OpenCode keeps them in OpenCode's session
instructions, renewed when CodexUI sends it a message and they changed; one on
Codex gets them as its developer instructions when it starts, and keeps those.
Ordinary chats get no system prompt, as before.

When the user asks a channel's chat to check their mail or what they have to
do, its instructions say to check their calendar too, reading it with the mail
(`CALENDAR_RULE`): flag a clash ahead of time, such as a meeting during a
flight, and for a trip or event in the coming weeks check what's still
unbooked or undone. They also say to retry a failed search
with a simpler query, and start the reply with anything it still couldn't
check. A reply the user owes becomes a draft, never a sent message
(`DRAFT_RULE`): the chat drafts it in its thread, in the account the mail came
to, with a create-draft call, since mail tools' reply commands send at once,
and adds the user's to-do to send it ("Send the reply to Isabel (draft
ready)"). It never sends, archives or deletes anything without the user's
explicit OK, and names no account: the channel's folder says how it reaches
the user's mail. Everything's chat reads
mail since it last looked, such as at the last `[Check-in]`, or takes the
morning brief's first look when it never has (see [Schedules](SCHEDULES.md#the-morning-brief)).
What a chat finds on its own gets the brief's judgment, word for word
(`FINDINGS_RULE`): what the user clearly has to do by a date (a deadline, a
payment, a booking at risk, a reply they owe) becomes their own to-do, several
for one goal as one to-do with steps; only what's optional or uncertain is a
suggestion. The chat asks only for a real choice, or before anything that
spends, sends or can't be undone, leads with what matters now, says in one
line what it added, and doesn't repeat what's already on the list.
Before it brings the user anything, it does the part it can (`LEGWORK_RULE`):
it compares, checks, drafts and prepares, then comes back with a decision and
its recommendation instead of a bare to-do. Only a step the user alone can do
(pay, sign, turn up, collect a document) becomes their to-do, with the rest
ready. Real legwork, such as comparing rental cars, runs as a task whose chat
ends with a decision card, so the channel's chat stays free. What the user
says they'll do by a time ("I'll send it tomorrow") becomes their own to-do
due then (`COMMITMENTS_RULE`), and every check-in reminds them when it comes
due, with a draft ready when one helps.

### Standing rules

As in Duet, the user tells Claude once what it can do without asking, or what
to leave alone, under Settings › What Claude can do without asking: a list of
plain sentences, each written or dictated with its mic ("Add bills as to-dos
without asking", "Never touch my personal Gmail"), saved with Save. Every
channel's chat gets them at the end of its instructions, in the user's words,
headed by `STANDING_RULES_INTRO`: they win over the lines before them, but no
rule lets a chat spend, send or delete anything without the user's explicit
OK (product principle 10), and the chat passes on the ones that apply to a
task it starts, in that task's instructions. They are read at the start of
each reply, so a change reaches every channel's chat at its next reply, which
starts a new Claude Code process because its instructions changed. Rules that
can't be read leave the chat its other instructions.

### Condensing a channel's chat

A channel's chat replies all day and never starts afresh, so its context
grows with every reply, and each reply reads all of it again. Claude only
condenses near the end of its window (1M tokens), so Everything's chat once
read over 300K tokens a reply. Instead, right after a reply ends, while the
provider's cache of the context is still warm and the user waits for nothing,
CodexUI condenses the chat once its context has passed the set point
(`src/server/chatCondenser.ts`):

- The set point is 200,000 tokens unless Settings › Proactive work says
  otherwise (100K to 500K there), and never more than 60% of the chat's model
  window, so a chat on a 128K model condenses at about 77K (`condenseSetPoint`
  in `src/types/proactive.ts`). The context is the last request's whole prompt,
  cached reads included, and its answer, as the composer's meter reads it.
- `condenseAfterReply` decides, in one place: only a channel's chat (any
  channel; `CONDENSING_KINDS`, which task chats could join), after a reply that
  finished, once per reply, never while a reply or background work runs, a
  question or permission waits on the user, or a Claude chat is paused at a
  usage limit. Nothing runs on a timer: a condense that fails, as when the
  model is out of usage, waits for the chat's next reply, and is never retried
  in a loop.
- `thread/compact/start` goes through the router to the chat's own backend,
  which condenses in its own way: Claude Code's `/compact`, Codex's own
  compaction, OpenCode's `session.compact`. The condense is a quiet reply of its
  own, marked `codexuiCondense` (`CONDENSE_TURN_FLAG` in `src/utils/turnAlerts.ts`):
  it alerts no device, even when it fails, marks no chat unread, shows no error,
  and is no reply to a task. Claude and OpenCode mark it themselves; Codex marks
  nothing, so the condenser, which hears turn events right after the scheduler
  and before the rest, marks the turn it starts next.
- A message sent while the chat condenses waits for that to end and starts a
  reply of its own. The chat shows one quiet line where it condensed, "Earlier
  messages condensed", live and when its history is read again, never a
  "/compact" bubble.

`npm run test:proactive` covers the rule and the decision; each backend's tests
cover its condense and how history reads it.

## A channel's chats and chapters

CodexUI keeps no copy of any conversation: each agent keeps its own chats, and
CodexUI reads them where they live, as it does to show them. A channel keeps
only a list of its chats, in the order they started (`chats`, `ChannelChat` in
`src/types/channels.ts`): each chat's id, the model it started on, when it
started, when it stopped being on duty (null while it is), and a bookmark of
how far it has seen the channel (`seenUntilIso`: everything said in the
channel before then it holds, or was handed). Exactly one chat is on duty, and
`threadId` names it. A channel saved with one chat reads as a list of one, on
duty, and is written back with both, so an older server still reads it
(`readStoredChats` in `src/utils/channelChats.ts`).

- **On duty.** Everything addressed to the channel's chat reaches the chat on
  duty at the moment it is sent: opening the channel, its check-ins and
  Everything's messages (through `ensureChat`), and every part the chat mailbox
  sends, a task note, a card's answer or a `[From …]` message, which goes to
  the chat on duty for any of the channel's chats (`onDuty`, `chatOnDutyFor`).
  An earlier chat is still the channel's: it keeps the channel's instructions
  for a reply it finishes off duty, its tasks land in the channel, and
  Everything's `channels read` reads replies across the chats, newest first.
  The chat on duty archived or deleted leaves the list, and the next open
  starts a new chat afresh, as before; any deleted chat leaves the list.
- **The handover.** A chat coming on duty is opened with one message
  (`buildHandover` in `src/server/channelHandover.ts`), headed `[Handover]`:
  "You're picking up an ongoing conversation. Here's what it's for, a condensed
  version of earlier messages, and the latest messages." It gives the channel's
  name and purpose (its instructions reach the chat as any channel chat's do),
  the newest condensed version any of the channel's chats holds when it is
  newer than the chat's bookmark (Claude's compact summary and OpenCode's
  compaction summary ride on their `contextCompaction` marks in history; a
  Codex chat's come from its rollout, `src/server/channelHistory.ts`), then
  everything said after it, in time order across the chats: the user's and
  CodexUI's messages, the replies, and one line per tool call (`[used
  todo_update: added "Book the Nagano car"]`), with no tool output, photos,
  reasoning, silent replies or earlier handovers. It takes at most a quarter of
  the receiving model's context window (100,000 tokens when unknown), leaving
  out the oldest first and saying how much. Its words never name an agent or
  a provider. The chat answers it with only `NO_REPLY`, a quiet reply that
  alerts nobody, and the chat shows the handover as one quiet line, "Picked up
  from earlier in this channel". A chat coming back on duty gets only what the
  others said after its bookmark, and not its own messages.
- **Searching earlier messages.** `channel_history` (`src/server/channelHistoryTool.ts`)
  searches what was said across all the channel's chats, best match first,
  with when each was said. Every channel's chat gets it: a Claude host tool in
  a channel's chats alone, a Codex dynamic tool for a channel's chat, and a
  tool in CodexUI's OpenCode plugin, whose list every OpenCode chat sees, so
  the tool refuses any chat that isn't a channel's and reads nothing.
- **Chapters.** A channel's chat never starts afresh, so its history grows
  even while it condenses. Right after a reply that leaves the chat on duty
  holding more than 30 MB of history (`CHAPTER_HISTORY_BYTES`: a Claude
  transcript file, a Codex rollout file, an OpenCode chat's history as its
  agent gives it), the channel moves on to its next chapter
  (`chapterAfterReply` in `src/server/channelChapters.ts`): a new chat on the
  same model and effort, opened with the handover, goes on duty, and the old
  chat stays in the list as history. Only after a reply that finished, once
  per reply, while nothing runs, no question, permission or decision card
  waits on the user, and no usage limit pauses the chat. Chapters never
  cascade, whatever the size: a new chat's answer to its handover is never
  weighed, a chat moves on only once it holds a message besides its handover
  (`holdsOwnMessages`), and a channel starts at most one chapter an hour, nor
  moves on from a chat on duty for less than an hour
  (`CHAPTER_MIN_INTERVAL_MS`, read from the chat's start, so it holds across a
  restart). Mail for the channel
  waits while the new chat is made, then goes to it. Nothing runs on a timer:
  a chapter that can't start, or that a new message interrupts, waits for the
  next reply. Today's channels carry on unchanged until a chapter is due.
- **One conversation.** Opening a channel opens its chat on duty. Once it has
  an earlier chat, a quiet line at the top, "Earlier in this channel", opens
  the chat before (`?earlier=1`), to read; there the line says whose chat it
  is and leads back to the channel. A link to any chat of a channel opens the
  channel. What Jo types into an earlier chat goes to the chat on duty, which
  the page opens, and the earlier chat says so above its composer. Every chat
  of a channel stays out of Chats, and Delete warns first for one that holds
  part of a channel's conversation (`deleteConfirmWords`).

`npm run test:channels` covers the list and its migration, the chat on duty,
the handover, the history tool, chapters and covering.

### Covering a paused channel

When a channel's chat runs out of usage, a backup model can answer in its place
until its own model is back (`src/server/channelCover.ts`). It is off until Jo
switches on Settings › Proactive work › Cover paused channels, which needs at
least one backup, and each channel can opt out with "Let a backup cover it" in
its sheet (`backupCovers`, on by default), as Jo might for a private channel.

- **When a backup takes over.** The chat on duty stopped because its model ran
  out: a Claude chat paused at a limit with no account to switch to, a Codex
  reply at its usage limit, an OpenCode reply out of credit or at a limit
  (reported as Codex's `usageLimitExceeded`). Only between replies, never with
  a question, permission or decision card from it waiting on Jo, and only while
  that model can't run now (`coverDecision`). The first backup, in Jo's order,
  that can run takes the channel: its earlier chat in the channel comes back,
  handed what it hasn't seen since its bookmark, else a new chat starts, handed
  the whole conversation (`startNextChat`). This handover asks the chat to answer
  what still waits, such as the message the chat that ran out never answered;
  with nothing waiting it replies `NO_REPLY`. A failed reply's error, such as a
  usage limit's, is never taken for an answer in any handover.
- **One chat acts.** The backup's chat goes on duty, so every message for the
  channel reaches it: Jo's, task notes, card answers, check-ins and
  Everything's. Mail waits while the switch happens, then goes out once. The
  chat that ran out stops going on by itself (`cancelLimitContinuation` for a
  Claude chat), and stays so after a restart.
- **Handing back.** Checked after each of the backup's replies and every 5
  minutes: once the main model has room again (its own check: for Claude, a
  saved account with room after its reset), the backup is idle with nothing
  asked, and it has covered for at least 30 minutes, the channel's own chat
  comes back on duty, handed what came in, what the backup replied and the
  tools it used, and answers that handover quietly. A cover that starts within
  an hour of a handback covers twice as long as the last, up to 8 hours, so a
  channel never flaps (`stepWhileCovering`, `nextCoverMinMs`).
- **A backup that runs out** moves the channel to the next backup that can run;
  none able, the channel waits as before, and comes back to its own chat as soon
  as its model has room.
- **The cap.** Backups that charge per use (OpenCode) may spend
  `coverDailyCapUsd` a day covering, $2 unless changed. What a covering chat's
  cost grows by counts towards the day, in Jo's time zone
  (`src/server/coverSpend.ts`). At the cap no cover starts, one that covers
  hands back, and Jo gets one fyi card that day. Switching covering off, for all
  or for the channel, hands back at once too.
- **Kept on the channel.** `cover` records which chat ran out, which covers,
  since when, when usage should be back and the least time it covers, written
  with the chat on duty in one save, so a restart carries on. A deleted backup's
  chat brings the channel's own chat back; with its own chat deleted, the
  backup's carries on as the channel's. Chapters wait while a backup covers.
- **On screen.** A covered channel opens with one quiet line: "DeepSeek V4.1
  Flash is covering while Claude is out. Back around tomorrow 8:00 AM." The
  handover the backup reads never names a provider or says why it changed.

## Everything and the channels under it

As in Duet, Everything is the root, the user's main channel, and every other
channel sits under it, one level deep. The tree is implicit: no channel stores
a parent (`isRootChannel` and `subChannels` in `src/utils/channelTree.ts`).
Reading flows up and work stays where it belongs:

- Everything's chat alone gets the `channels` tool: `list` gives each channel
  under it with its purpose, its open tasks and cards by state, its last
  activity (the newest of its chat's last reply and its tasks' results) and
  its own check-in when that is on; `read` gives a channel's recent replies as
  text, newest first, each with what it answered, 5 unless asked for up to 10,
  each cut at 1,500 characters and all of them at about 8,000. Neither counts
  a reply that said only `NO_REPLY`. `message` sends
  a channel's chat a request or a note through the chat mailbox, headed
  `[From channel “Everything”]`, as a task's chat gets a follow-up, and the
  answer stays in that channel. The tool loads with every request, so its
  description stays short. Other Claude chats never get it (`availableIn`),
  and the tool refuses a call from any chat but Everything's. Everything's
  chat on Codex gets it as a dynamic tool when it starts; on OpenCode, CodexUI's
  plugin lists it in every chat, so its description there says it's
  Everything's.
- Nothing a channel does is copied into Everything's chat: a task's `[Task]`
  notes go only to the chat that follows it. Everything reads on demand, and
  its morning brief covers every channel, and the user's mail and calendar
  (see [Schedules](SCHEDULES.md)).

## Which model runs new work

The chats CodexUI starts on its own, a channel's, a task's and a repeat's
fresh run, start on Jo's main model: any model the composer lists, Claude,
Codex or OpenCode's `opencode:<provider>/<model>`. Until he picks one, it is the
model new Claude chats always had. When the main model can't run now, a new
chat starts on the first of his backup models that can; when none can, on the
main one all the same, which does what it always did: a Claude reply waits for
usage and goes on by itself, and an agent that can't start a chat says why.
Only new chats are placed so: a chat that exists stays on its model, unless
a backup covers its channel while it is out of usage (see [Covering a paused
channel](#covering-a-paused-channel)).

Jo picks them in Settings › Proactive work (`ProactiveModelSettings.vue`), from
the composer's model list, grouped the same way: the main model, or "Default",
which says which model that is now, and up to 5 backups in order, never the
main model or one twice. Each choice saves at once; a main model that was a
backup leaves the backups in the same save.

New tasks may start on a model of their own: "Tasks start on" is "Main model"
until Jo picks any model there (`taskModel`, '' for the main model). Every new
task chat starts on it, whether a channel's chat (`todo_update start`), a
page's Start or Start sheet, or a repeat's run in a new chat starts it, with the
backups after it when it can't run (`task` in `ProactiveChatStart`); channels'
chats stay on the main model. A task started by a chat in no channel runs on
that chat's own model and effort instead (`like`), so work Jo starts on Opus
stays on Opus whatever tasks start on; the backups still come after it, and if
the chat's model can't be read, the task starts on the one in Settings. A model Jo picks for one task, as he starts it or moves it, is never
switched for a backup: when it can't run now, he hears why and picks again,
offered his first backup that can (`unavailable` in `proactiveChats.ts`).

Each of the two has an effort under it, from those its model takes: `mainEffort`
('' for CodexUI's default, `CODEXUI_DEFAULT_REASONING_EFFORT`) and `taskEffort`
('' for the main model's). The Start sheet picks one for a single task, and a
repeat's own effort wins over both. A model that doesn't take the effort, such
as a backup, starts at its own default; picking a model in Settings that doesn't
take the saved effort clears it in the same save.

Whether a model can run now is what CodexUI already knows, never a test reply
(`src/server/proactiveModels.ts`):

- Claude: signed in with its host up, and a saved account with room by
  claude-swap's last reading (the active account, or with automatic switching
  on, any not switched off); without claude-swap, while no chat waits for usage.
- Codex: signed in, and its own usage read (`account/rateLimits/read`) shows no
  limit reached, or credits to go on with.
- OpenCode: its service answers, it lists the model (its provider is
  connected), and no reply on that provider failed for credit or at a limit
  (`provider.*-limit`, `provider.quota`, HTTP 402 or 429) in the last 30
  minutes.

With no backup, nothing beyond whether the main model's agent can start a chat
is checked, as before. A channel's or a task's chat on Codex or OpenCode gets
what a Claude one gets: the channel's instructions in that agent's name, the
to-do and card tools, and for Everything's chat, the channels tool.

## Tasks in channels

A to-do's `channelId` names its channel; missing or null means Everything only.

- `todo_update` `add` from a channel's chat puts the task in that channel.
  Everything's chat and every other chat add tasks to Everything.
- Everything hands work down: its chat's `add` and `start` take a `channel`
  (a name, as "holiday plans" or "#holiday-plans", or an id). The task goes in
  that channel and runs in its folder, and that channel's chat follows it
  (made first if the channel has none), so its `[Task]` notes go there alone;
  Everything's chat stays linked from the task's page. Everything starting a
  task that lives in a sub-channel hands it down the same way, unless it works
  on it here. Any other chat may name only the channel its tasks go in anyway.
- `todo_update` `list` with `channel` shows that channel's tasks alone.
- `POST /codex-api/todos` takes an optional `channelId`, for "Add a task" in a
  channel's Tasks view. It must name an existing channel. With `userDoes: true`
  and `steps`, each `{ text, dueAtIso? }`, it makes the user's own checklist:
  one to-do whose items they tick on its page
  (`PATCH /codex-api/todos/<id>/steps/<index>` with `{ done, text? }`), and
  which comes up on Tasks as its next item comes due.
- `todo_update` `list` shows each task's channel by name.
- Deleting a channel keeps its chat, which becomes an ordinary chat, and moves
  its tasks to Everything.

Inbox cards need nothing more: the page maps a card's chat to its channel
through the channel list.

## Starting and messaging tasks

Every chat CodexUI hosts, Claude, Codex or OpenCode, has two more `todo_update`
actions. Codex accepts dynamic tools only when a chat starts, so older Codex
chats do not have them.

- `start` runs a task now: give `todoId`, or the fields `add` takes to create
  the task first. Its chat is always a new chat, on the model new work runs
  on, in the task's folder,
  else the channel's, else the calling chat's. Its first message is the task's
  brief, as Start task writes it: the user's part (title, note, steps,
  decisions and updates, resources), then what only its chat is told (the
  `instructions` the task was given, and how a chat runs a task to the end).
  The task's page never shows its instructions; Start task's sheet lets the
  user edit their part and adds the rest. The chat that starts a task follows it and
  gets its `[Task]` notes; a chat that suggested it before stays linked from
  its page. A task started by an ordinary chat stays in Everything. One reply
  can start at most 3 tasks; past that, `start` refuses and says to suggest
  the rest.
- `start` with `here: true` works on the task in the calling chat instead: the
  task's chat becomes that chat (`runHere`), and until the chat finishes it, the
  task takes that chat's live state, as a started task takes its own chat's:
  Working while it replies, Needs input while it waits on the user (with its
  question), Paused at a usage limit, Failed when its last reply failed, and
  otherwise Idle with its line, so a project worked on for days never says
  Working while nothing runs. Two things differ, since that chat does other
  work too: a result it finished stays Ready for review whatever the chat does
  next, and the chat's decision cards and last reply aren't the task's. Its
  page names the chat. It makes no chat, takes nothing from the reply's
  allowance, and sends no notes.
- `add` (or `update`) with `queue: true` and a `queueReason` queues the task for
  the calling chat to start itself later ("Queued · Starts once the rental car
  is booked"; its page names the chat); the queue goes once the task starts,
  runs here or is done.
- Tasks' composer and a row's Start call `POST /codex-api/todos/start`:
  `{ todoId }` starts a task the user has, and `{ text, note?, dueAtIso?,
  channelId?, steps? }` adds one in their words and starts it, as Duet's Tasks composer
  does. Its chat is a new chat in the task's folder, else its channel's
  (Everything's for none); no chat follows it. Every brief, from a page or a
  chat, ends with how its chat runs the task to the end, since a task started as
  a chat of its own is work Claude does for the user, whoever wrote it down.
  When it can't start, the answer is `{ error }` in words the page shows (503
  while no chat can start), and nothing is added. Words typed in the composer
  get a capital first letter when their first word is all lower case, and a
  task added from them asks its chat, in the brief, to give it a short title in
  its first reply ("Make a beach day packing list"); the user's words stay in
  the brief. A started task's new title renames its own chat, so Chats says the
  same.
- `message` sends text to a started task's chat through the chat mailbox: it
  waits while that chat replies, retries, and survives a restart. A done task
  is reopened first. A task nobody follows is followed from then on by the
  chat that messaged it.
- A task's page's Start task opens the Start sheet (`StartTodoSheet.vue`): its
  first message, which Jo can edit, the folder, and the model, which shows the
  one tasks start on until he picks another. It starts through the same route,
  with `{ todoId, message, cwd, model? }`, and the task is linked to its chat in
  the start's own save.

### Moving a task to another model

A started task's ⋯ offers "Move to another model", for a task with a chat of its
own that isn't done (`taskMoves.ts`). Jo picks any model the composer lists, on
any agent. CodexUI starts a new chat on it in the task's folder, opened with a
handover built as a channel's is (`buildHandover`): the task's brief as it stands
now, the newest condensed version any of its chats holds, and the latest
messages, sized to the new model, naming no provider. The new chat answers what
still waits, as a backup covering a channel does, and otherwise replies only
`NO_REPLY`; it shows the handover as one quiet line, "Picked up from this task’s
earlier chat". The task points at the new chat in one save that keeps its line,
its wait for review and who follows it, and the chat before stays as its
earlier chat (`earlierChats` on the task).

- **Always a new chat.** A move goes through the handover even between two models
  of one agent, so it reads the same every time. To switch a chat's model in place,
  within one agent, Jo uses the composer's picker in the task's chat.
- **Never mid-reply.** A move is refused while the chat replies or runs background
  work, while a question, permission or decision card from it waits on Jo, and on
  a model that can't run now, each saying why for Jo to try again after. Mail for
  the chat waits while it moves.
- **The earlier chat stops acting for the task.** The follower and the lifecycle
  follow the task's chat, so the earlier chat's replies send no `[Task]` notes and
  change nothing on the task. Mail addressed to it (task notes, card answers,
  messages) goes to the task's chat now, as a channel's goes to its chat on duty;
  a Claude chat paused at a usage limit no longer goes on by itself.
- **On screen.** The task's conversation shows a quiet "Earlier chat" line under
  its brief, which opens the chat before to read. There the line says whose chat
  it is, with "Back to the task", and what Jo types goes to the task's chat now.
  Earlier chats stay out of Chats, their files stay in the task's Made list, and
  deleting the task sends them to Archive with it.

`npm run test:chat-tasks` covers the move (`tests/taskMoves.test.mjs`);
`npm run test:channels` and `npm run test:proactive` cover which model a task
starts on.

A message names its sender on its first line, and the task's chat shows it
apart from what the user typed there:

```text
[From channel “Everything”] Also check whether the policy covers the rental car excess.
[From chat “Fix the build”] Skip the flaky test and rerun.
```

Every task is the user's: work they asked for (one task per ask), something
only they can do (`add` with `userDoes: true`, a tick box on their list), or an
idea they'd want (`add`, a lightbulb). The tool descriptions tell every chat to
run work the user asked for itself, in its own chat, here, or queued with a
reason, and to add an idea only for work nobody asked for, or what needs the
user's explicit permission (spending money, sending messages for them, anything
that can't be undone), saying why in its note or asking in a decision card.
The user reads a task's title, note and steps as written: `add`, `start` and
`update` refuse ones that name CodexUI's tools or their arguments or talk about
"the user", and a title with a file name or path, saying how to write them
(`src/server/taskVoice.ts`); guidance for the task's chat goes in `instructions`.
While a chat works on a task (its own, or one it took on here), `add` and
`start` refuse a new task unless the call passes `separate: true`, and the
refusal steers that work's steps, checks and follow-ups into the task's steps
and updates; a check-in may still suggest. `add` and `start` return an open
task with the same text in the same channel, ignoring case and spaces, instead
of adding another.

## A task's line

Each task keeps one line for the user (`headline`), which its row, its page and
its alerts show. The chat working on it sets it with `update` or `complete`
whenever where it stands changes: what it's doing, what it needs, what's ready.
A new reply in the task's chat starts the line afresh. A reply that ends
without writing one gives the task back the line it had before, as Duet's Idle
rows keep their last result ("Idle · Your six-item list for Saturday is
ready."), so small talk never becomes the line. Only a task with no line yet,
or one the reply marked ready without one, takes the reply's first plain
sentence, skipping headings, labels, code and list markers; `NO_REPLY` is
never one. A reply that wrote
a line alerts with it on Web Push and Telegram. Rows never name a chat or a tool: a working task says its line or its
latest update ("Just started" in its first minutes), one that needs input says
the exact question or approval (its chat's newest open decision card folds into
its row), a paused one when it resumes ("Resumes 4:10 PM"), a queued one why it
waits, and one put off when it comes back ("Not yet · Back Mon 21 Dec, 9:00 AM").

### Not yet and comments

The first row of a task's ⋯ is Not yet, while the task waits on the user (To
do, Suggested, Needs input, Failed, Ready for review, Idle): In 1 hour, This
evening, Tomorrow morning, This weekend, Next week, or Pick a date (9:00 AM).
The task waits in Later and comes back at its time as it was, with a dot until
opened; the ⋯ then says when it comes back, to change it or bring it back now.
Finishing or starting it, or a new reply in its chat, ends Not yet. PATCH
`/codex-api/todos/:id` takes `snoozedUntilIso` (null brings it back), and
`todo_update update` takes `notYet`, only when the user asks.

Before a task starts (and between a repeat's runs), its page has "Add a comment"
with the mic. Comments (`POST /codex-api/todos/:id/comments { text }`, `DELETE
…/comments/:index { text }`) show under Decisions and updates as "You", travel in
the brief in their own block, and win over the note and steps; at most 50, none
ever dropped, and no chat writes one. On a task worked on in another chat, the
field says "Add a reply", and the comment also reaches that chat through the
mailbox, headed `[From task "<title>"]`.

### Swipes on a row

On a phone, a task's row answers to touch as a row in iOS Mail does
(`src/utils/rowGesture.ts`):

- A swipe to the right ticks the task off, or brings a done one back, as the
  finger lifts: it's frequent, and as easily undone.
- A swipe to the left never acts by itself. Past the threshold the row rests
  open on Delete, or Dismiss on an idea, and only a tap on that button acts. A
  tap on the open row closes it without opening the task, as do a swipe back, a
  touch anywhere else and another row opening, so one row is open at a time.
- A long press opens the task's details.
- Delete takes the row off the list at once and leaves "Deleted “…” · Undo" at
  the foot for 6 seconds. The server hears of it, which stops and archives a
  started task's own chat, only once that note runs out, another delete, dismiss
  or answer takes the note, or Tasks closes. Undo brings the row back with nothing
  sent (`src/components/content/tasks/useTasksUndo.ts`). The trash button on a
  task's page asks for a second tap instead.
- Dismiss makes an idea done as Dismissed (`dismissed: true`), with the same
  Undo: it goes under Resolved, and a chat adding it again within 30 days gets
  it back.

Rows in Chats still act as the finger lifts: a swipe to the left archives the
chat, with Undo, and one to the right pins it.

## A task's steps

A task has up to 30 steps, each its words, where it stands (to do, doing, done
or skipped) and, once done, a short result and when it landed (`TodoStep` in
`src/api/chatTasks.ts`). The task's chat ticks them with `update` as each
starts and ends: steps it already has, given alone, change alone, and any
other list replaces them, each keeping the status, result and dates of a step
with the same words. The store stamps when a step landed (`doneAtIso`, in
`mergeSteps`) as it turns done, keeps that while it stays done, and drops it
once the step is anything else; no chat or page sends it. Steps saved as words
alone read as still to do. The task's page says "Suggested steps" before it
starts, "What Claude is doing" while it runs, with the step at work spinning,
and "What Claude did" once it is over, done steps ticked with their result in
grey and the day each landed beside it ("Mon 14 Dec"). A list longer than 8
shows its open steps and the latest 3 done, then "Show all 24"
(`calmSteps`). A chat that never ticks them has its TodoWrite plan mapped onto
them.

Every chat's tool instructions (`MILESTONES_RULE`) ask it to track a piece of
work it does over more than a reply or two (a feature, a round of fixes,
research) as one task, worked on here with `start` and `here: true`, named for
the user's outcome. Its steps are milestones the user would recognise (built,
checked, live), each ticked done with a plain result as it lands, with more
added as the work grows and the line on the latest. A later ask toward the same
outcome is a new milestone on it; a different outcome is its own task
(`separate: true`). Never a task per message, step or quick question.

## Finishing a task

A task a chat suggested or started ends its brief by asking that chat to finish
it with `todo_update complete` (its own task needs no `todoId`), and to reply
with the result itself, never the list's bookkeeping; `complete` answers
"Finished …" and says nothing of the list. From the chat
working on the task, that leaves it Ready for review, with a line saying what's
ready, until the user clears it with ✓ or a swipe to the right; `review: false`
closes a chore with nothing to look at at once, as `complete` from any other
chat does.
`complete` takes everything `update` takes, so a chat ticks off its last steps,
adds updates and lists what it made in the same call, and all of it is saved
with the finish. Every action refuses a field it doesn't take, before anything
is saved, and says which actions take it ("review goes with complete"), so
nothing a chat writes is dropped without a word.
When the user must sign off on something that can't be undone, the chat also
posts a review card: approving it marks the task done; asking for changes or
rejecting leaves it open. Opening a result leaves it Ready for review, as Duet
keeps unopened results for days, and clears its dot on that device; the user
writing into the task's chat puts it back to work, and a reply that flags
nothing new leaves it Idle, Duet's dotted grey ring: open, with its line, and
nothing new for the user, last in In progress. A done task records who ticked it off: its Resolved
row says "Done by you" or "Done", and its page names the chat ("Done by
Everything"). The user writing into a done task's chat opens it again, so the
chat finishes it again once that is handled; notes and `[From …]` messages do
not. A task that repeats opens again as each run's reply starts (see
[Schedules](SCHEDULES.md)). Otherwise the user's own to-dos, and tasks a chat
works on here, change only when ticked or finished by their chat.

## Storage and API

Channels live in `$CODEX_HOME/codexui-channels.json` (mode 600, written
atomically), each with its list of chats and the one on duty. Everything is not saved until it changes; until then it runs in
the folder new chats default to as far as the server knows: the active
project, else the first saved one, else the home folder. Messages on their way
to task chats wait in `$CODEX_HOME/codexui-task-messages.json`, the
standing rules in `$CODEX_HOME/codexui-standing-rules.json`, the proactive
work settings in `$CODEX_HOME/codexui-proactive.json`, and what backups spent
covering today in `$CODEX_HOME/codexui-cover-spend.json`, never in the
repository. A damaged file is reported and never overwritten.

| Request | Answer |
|---|---|
| `GET /codex-api/channels` | `{ data: snapshot }` |
| `POST /codex-api/channels` `{ name, icon, color, purpose?, cwd? }` | `{ data: { snapshot, channel } }` |
| `PATCH /codex-api/channels/<id>` with any of those fields, or `backupCovers` | `{ data: snapshot }` |
| `DELETE /codex-api/channels/<id>` | `{ data: snapshot }` |
| `POST /codex-api/channels/<id>/chat` | `{ data: { threadId, snapshot } }`: the chat on duty, made if the channel has none |
| `GET /codex-api/standing-rules` | `{ data: { rules, updatedAtIso } }` |
| `PUT /codex-api/standing-rules` `{ rules }` | `{ data: { rules, updatedAtIso } }` |
| `GET /codex-api/proactive-settings` | `{ data: ProactiveSettings }` |
| `PUT /codex-api/proactive-settings` with any of `condenseAtTokens`, `mainModel`, `taskModel`, `mainEffort`, `taskEffort`, `backupModels`, `coverPausedChannels`, `coverDailyCapUsd` | `{ data: ProactiveSettings }`, the other fields kept |
| `POST /codex-api/todos/start` `{ todoId, message?, cwd?, model?, effort? }` or `{ text, … , model?, effort? }` | `{ data: { todo, todos, threadId } }`; a model that can't run answers 503 `{ error, unavailable: { model, backup } }` |
| `POST /codex-api/todos/<id>/move` `{ model }` | `{ data: { todo, todos, threadId } }`; refused with 400, 404, 409 or 503 and `{ error }` |

A save of the standing rules keeps each as one line, in the order given,
leaving out empty ones and repeats in any case; it takes at most 20 rules of
at most 300 characters (`src/types/standingRules.ts`). The proactive settings
take a set point that is a whole number from 1,000 to 2,000,000 tokens, a main
model name ('' for each chat's own), a task model name ('' for the main model),
an effort for each ('' for the default, or for tasks the main model's),
at most 5 backup model names, whether
backups cover paused channels, and a daily cap from $0.50 to $100, to the cent;
a value it can't take answers 400 with a plain sentence
(`src/types/proactive.ts`).

A name is required, at most 40 characters, and unique ignoring case. The icon
and colour come from the lists in `src/types/channels.ts`. A purpose is at
most 2,000 characters. A folder must be a full path to an existing folder
CodexUI can open, checked as the folder picker checks one; a new channel
without one runs in Everything's folder. Everything can be renamed or changed
but not deleted.

Errors answer `{ error }` with status 400, 404, 409 or 503; the page shows the
message as is. Every change publishes `codexui/channels/updated` with
`{ snapshot }` to open pages.

The shared types and client are `src/types/channels.ts` and
`src/api/channels.ts`; the tree (`isRootChannel`, `subChannels`, where each
task and card lives) is `src/utils/channelTree.ts`. The server side is
`src/server/channelService.ts` with its store and routes,
`src/server/proactiveChats.ts` for the chats CodexUI makes and
`src/server/proactiveModels.ts` for which model runs them, `start`, `message` and
`channel` in `src/server/todoTool.ts`, and Everything's `channels` tool in
`src/server/channelsTool.ts` with `claudeChannelsTool.ts`. The message format
is `src/utils/taskMessages.ts`. `npm run test:channels` covers it.
