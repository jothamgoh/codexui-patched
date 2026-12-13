# Inbox cards

Chats post cards to the inbox when they need the user: a decision, a review of
finished work with proof, or an FYI. The user answers them in Tasks, from any
device, and the answer goes back to the chat that posted the card as a new
message starting with `[Inbox]`, so the chat carries on. Nothing pending leaves
on its own: a card stays open until someone closes it on purpose, the user by
answering it, or the chat that posted it (see [Closing a card](#closing-a-card)).

Tasks lists cards beside to-dos, each in its state (`src/utils/taskStates.ts`):
decisions under Needs input (answered from the row, with a few seconds to undo),
reviews and FYIs (notes, last) under Ready for review, a card put off with Not
yet in Later until its time, and answered cards, and cards their chat closed,
under Resolved. In a channel's
Tasks, the channel's chat's cards and its tasks' chats' cards show. Chats lists
the chats themselves: those that need the user, those at work, and the rest,
each with only its live state.

## Cards

A chat posts a card with the `inbox_post` tool. A card has one of three kinds.

| Kind | Use it for | Answers |
|---|---|---|
| `decision` | A choice only the user can make, with options and a recommendation | Pick an option (or type an answer when there are no options), or reject them all |
| `review` | Finished work that needs sign-off, with proof attached | Approve, request changes (with a comment), or reject |
| `fyi` | News that needs no answer | Got it, with an optional reply |

A card also has a one-line title, a markdown summary, a recommendation, a
priority (`urgent`, `high`, `normal` or `low`), and evidence: absolute paths of
files on the CodexUI computer, and http(s) links. The tool rejects evidence
files that do not exist. `kind`, `title` and `summary` are needed to post, and
a decision also needs its recommendation, as every one of Duet's does: the tool
refuses a decision without one and says what to add. A call that closes a card
leaves them out.

One chat can have at most 20 open cards. To change a card, the chat posts a new
one with `replacesItemId`; the old card is marked as replaced.

Cards are not tasks: `todo_update` keeps the user's tasks, while a card asks
for an answer that comes back to the chat. To propose new work, a chat adds it
to the user's Tasks list with `todo_update` instead of posting a card. A chat
the user is talking to right now asks in its reply instead.

## Closing a card

A chat closes a card it posted when the user answers the card's question in
the chat, or the card no longer applies, as Duet clears a question once it is
answered in chat. It calls `inbox_post` with only `closeItemId` and
`closeReason`: a few words why, as the user reads them ("You answered in
chat", "No longer needed: the trip is cancelled"). It never closes a card the
user still has to decide, and never answers a card for them. The tool's
instructions and every channel's say so in the same words (`CLOSE_CARD_RULE`
in `src/server/inboxTool.ts`).

- Only the chat that posted a card can close it, and only while it is open; a
  snoozed card is still open. A card already answered, replaced or closed
  stays as it was, and the tool's answer says so. Another chat's card and an
  unknown id are refused.
- A closed card keeps when and why: `status: 'closed'`, `closedAtIso` and
  `reason`. Nothing goes back to the chat (no `[Inbox]` message) and nothing
  alerts; open pages get the new snapshot.
- It no longer waits on the user: it leaves the open list in Tasks, the
  floating card, the Tasks tab's dot, the morning brief, the `channels`
  tool's counts, and a started task's open question. It shows under Resolved,
  quietly, as "Closed by Everything · You answered in chat", and its sheet
  shows that line in place of the answers. The user can no longer answer it.
- In the posting chat's feed, the close is a row of its own ("Closing the
  card…", then the card's state), the row of the card it posted says
  "Closed · You answered in chat", and the live step says "Closing a card".

There is no route for closing: the browser can't close a card for a chat. The
user ends a card by answering it.

## Who gets the tool

- Every Codex chat started from CodexUI, including voice chats, gets
  `inbox_post` as a dynamic tool with its instructions. Codex only accepts
  dynamic tools when a chat starts, so older chats do not have it.
- Claude chats get it from the in-process `codexui` MCP server, next to
  `todo_update` and the retired `automation_update` (see
  [Schedules](SCHEDULES.md)). Everything's chat also gets `channels` there,
  and no other chat does (see [Channels](CHANNELS.md)): a host tool may name
  the chats it is for, read with the descriptions at the start of each reply. Its description carries the instructions. The server's tools load with every request, not behind tool
  search, and the session records neither them nor the prompt, so each reply
  gets the tools as CodexUI has them now. An older chat whose session still
  keeps a copy of them has it removed when it next resumes, once; the
  transcript from before that stays beside it as
  `<session>.jsonl.before-tool-refresh` until the chat is deleted.

## Alerts

A new decision or review that is not `low` priority alerts the user's devices
the way a chat alert does: Web Push on each device by that device's setting,
and Telegram when it is on. The title says what is needed and names the chat
("Needs input · Dark mode", "Ready for review · …"), the body is the card's
title, and the push opens the card's sheet in Tasks at `/#/tasks?card=<id>`
(pushes sent before Tasks said `/#/?activity=all&card=<id>`, which still
opens the card there). Telegram gets the title and the link only. FYIs and `low` cards wait in the inbox
without a push.

Quiet hours do not hold card alerts back: a card asks for an answer, so like a
question or an approval it alerts at once.

Answering a card sends no push, and neither does a chat closing one. The
chat's reply to the answer alerts as any finished reply does.

## Getting the answer back

When the user answers, the server sends the chat a message that names the card
and carries the comment:

```text
[Inbox] Changes requested on your review “Add dark mode toggle” (card ibx_1a2b3c4d5e6f):
Rename the toggle to “Theme”.
```

- An answer waits while its chat is mid-reply, and goes out once the reply
  ends: the server follows each chat's turn events from Codex and Claude.
- Answers for the same chat go out together as one message, in the order they
  were given, separated by a blank line, with any [task notes](#task-follow-ups)
  waiting for that chat. `parseChatMail` in `src/utils/chatMail.ts` reads them
  back for display. The chat mailbox, `src/server/chatMailbox.ts`, does the
  sending for both.
- A failed send is retried every 30 seconds and after the chat's next reply.
  After 5 failures the answer is marked `failed` until the user retries it.
- A plain "Got it" on an FYI sends nothing.
- Answers survive a restart: the server retries waiting answers within 30
  seconds of starting.

## Task follow-ups

A chat that suggests a task with `todo_update` follows it, as Duet follows the
session it sets up. Once the user starts the task, the suggesting chat (C)
hears how the task's chat (T) is doing through `[Task]` notes:

```text
[Task] “Book the Nagano rental car” finished a reply (task 6f1c…, chat 019a…):
Booked a 4WD at Iiyama station. Pickup 23 Jan, 10:00.
(The user sees this note as a card. If you have nothing to add, reply with only NO_REPLY.)

[Task] “Book the Nagano rental car” was marked done (task 6f1c…).
(The user sees this note as a card. If you have nothing to add, reply with only NO_REPLY.)
```

- T finishing a reply sends a note with the first 600 or so characters of the
  reply, once T has stayed idle for 20 seconds (2 minutes after a reply that
  said T carries on by itself), so replies in a row make one note. It goes
  only when those replies brought news, since each note costs C a reply in its
  feed: a new line for the task, a change to its steps, something listed as
  made, a decision or update, or a result newly waiting for review. A reply
  that answers a follow-up C sent with `todo_update` `message` always goes, and
  so does one that stopped with an error. A reply that changed nothing, such
  as T answering the user's thanks in its own chat, sends nothing; one the user
  interrupted sends nothing either. A new reply in T puts the task's line and
  its wait for review aside and gives the line back when it writes none (see
  [A task's line](CHANNELS.md#a-tasks-line)), so neither counts as news.
- No note while T is replying, runs background work, or waits on the user for
  an approval, a question, or an open decision or review card: the user is
  alerted directly, and T's next reply brings the news.
- Marking the task done or deleting it sends a last note and ends the
  following, unless C did it itself through `todo_update` or the user did it
  (see the next point); reopening the task follows it again. When T marks its own task done mid-reply, the note waits
  for that reply's note and both go out as one message; should that reply
  fail, the task opens again and C hears only of the failure. When another
  chat ends the task, the note goes at once, with the note for a reply T had
  already finished if that reply brought news; a reply T is still writing
  sends nothing.
- When the user ends the task themselves, ticking it done (on a page, or by
  approving its review card) or deleting it, C gets no note and no reply
  starts: the user knows, and `todo_update` `list` shows the task as done. The
  mailbox cannot keep a note for C's next reply without starting one, so the
  note is dropped. A C that has queued tasks still hears, since one of them
  may wait on this task, and a reply T finished just before, with news, goes
  as usual.
- The note already shows in C's feed as a card with T's reply, so C never
  restates it. C writes only to add something the user needs (a decision, a
  review card, a next step or question); otherwise it replies with only
  `NO_REPLY`. Claude almost never ends a turn without text, but it follows a
  crisp "reply with only NO_REPLY" well, so the channel instructions, the
  `todo_update` description and each note's last line all ask for it. That
  line is for C alone: `parseTaskNote` drops it, so the card's excerpt is T's
  words, and `withoutTaskNoteReminders` keeps it out of search snippets,
  previews and the watch. A chat whose first message is a note previews as
  "Task update · Book the Nagano rental car".
- A silent reply never shows: `NO_REPLY` (in any case, wrapped in backticks,
  asterisks or quotes, with or without a full stop), or, to notes alone, no
  words at all (`isSilentReply` and `isSilentTurn` in
  `src/utils/silentReplies.ts`, which every reader below shares). The feed
  never shows `NO_REPLY`, not even while it streams in, and then hides that
  reply and its work (`withoutSilentNoteReplies` in
  `src/components/content/chat/workLog.ts`). Notes that bring news (a task's
  reply, or the error it stopped with) stay as cards, as Duet shows a task's
  result in its channel; a note that only says a task was marked done or
  deleted leaves with the reply. All of it stays when the reply posted a card,
  added or started a task, changed files, or hit a failure or a question. In
  any other reply, `NO_REPLY` renders nothing and the message it answered
  stays.
- A silent reply is silent everywhere else too. `SilentReplyMarker`
  (`src/server/silentReplyMarker.ts`) marks its completion (`codexuiSilent`),
  so it sends no push or Telegram message unless it fails, even when the
  message also carried an inbox answer. The page marks no chat unread for it
  and gives the chat back the time it had; a Claude chat's activity time skips
  it and the notes it answered, so the chat keeps its place in lists. It is no
  chat's latest reply: not for Chats, thread outcomes, the `channels` tool,
  the morning brief, `todo_update` `list`, a task's line, the chat details or
  the watch, which all use the last reply that said something. A task chat's
  own `NO_REPLY` sends its follower no note. A Codex chat keeps its own time,
  so after the next refresh one can still show as unread.
- A chat is never told about itself, nor about T's own replies to `[Task]`
  notes, so two chats that follow each other's tasks cannot trade notes.
- Suggested tasks are followed unless the chat passes `follow: false`; the
  user's own to-dos never are. A chat that starts a task itself with
  `todo_update` `start` follows it too (see [Channels](CHANNELS.md)). `todo_update` `list` shows each task's state
  in the words the app's rows use (to do, suggested, queued, working, paused,
  needs input, failed, ready for review, idle, not yet with when it comes back,
  repeating, done), with when and a one-line outcome where it has one and what
  each word listed means, its chat id and its `#/?todo=<id>` link. A task a chat
  works on here sends no notes.
- Notes go out through the same mailbox as inbox answers, in one message with
  any answers waiting for C. They survive a restart in
  `$CODEX_HOME/codexui-task-notes.json` (mode 600). A note C does not take
  after 5 tries stops the following, and the server log says so.
- C's reply to a message of `[Task]` notes alone sends no "reply finished"
  push, Telegram message or page alert, and stays out of the Activity list,
  unless it fails: T's finish already alerted the user, and C asks with an
  inbox card when it needs them. A message with an inbox answer alerts as
  before, and so does a quiet reply the user writes into.
- C's transcript shows each note as a task update: the task's name and how it
  is doing now, which open the task, and under them the start of the reply,
  expandable. The reply shows as plain prose (`plainProse` in
  `src/components/content/chat/plainProse.ts`): no markdown, each link as its
  words, and paths under the home folder as `~/…`. A followed task's page says
  which chat follows it.

The code is `src/server/taskFollower.ts` with its note store, the format in
`src/utils/taskNotes.ts`, and the alert rule in `src/utils/turnAlerts.ts`.
`npm run test:chat-tasks` and `npm run test:inbox` cover it.

## Storage and API

Cards live in `$CODEX_HOME/codexui-inbox.json` (mode 600). The file keeps every
open card, every answer still on its way, and the newest 50 other cards. A
damaged file is reported and never overwritten.

| Request | Effect |
|---|---|
| `GET /codex-api/inbox` | The snapshot of all cards |
| `POST /codex-api/inbox/<id>/answer` `{ verdict, choice?, comment? }` | Answers a card |
| `POST /codex-api/inbox/<id>/snooze` `{ untilIso }` | Snoozes a card, or wakes it with `''` |
| `POST /codex-api/inbox/<id>/retry` | Retries an answer that could not be delivered |

Each answers `{ data: snapshot }`, or `{ error }` with status 400, 404 or 409.
Answering a card its chat closed answers 409.
Every change publishes `codexui/inbox/updated` with `{ snapshot }` to open pages.

The shared types, client and helpers are in `src/types/inbox.ts`,
`src/api/inbox.ts` and `src/utils/inbox.ts`. The server side is
`src/server/inboxService.ts` with its store, tool, routes and alert copy next to
it. `npm run test:inbox` covers it.

## Next steps

1. **Video proof.** Reviews carry a screen recording as well as screenshots.
2. **Watch and voice.** Answer simple cards from the watch and by voice.
3. **Learning from answers.** Track how many rounds of changes each card needs,
   and distill the comments into guidance chats read before posting.
