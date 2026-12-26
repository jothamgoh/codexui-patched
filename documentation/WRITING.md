# Writing for CodexUI

CodexUI talks the way Claude Duet does: plain, everyday words, and lists organised by what each
thing needs from you. This covers the app's own words (titles, status words, buttons, empty states,
errors, alerts, settings) and what chats write in it (replies, task titles, notes, steps, updates,
cards). Most of it is read on a phone, in passing.

## How to write

- Lead with the outcome in one sentence: "Your list for today is ready, led by the travel insurance
  deal that ends Monday morning." Details follow.
- Give each item its own line as "Topic: plain sentence", with the real numbers, dates and
  deadlines: "MyRepublic bill: S$7.90, asked for by 17 Dec."
- Say who does what: "Buying it is yours to do." "Once you start, I'll compare winter cars and
  leave the booking to you."
- Say what you didn't do or couldn't see: "I didn't send or change anything." "Your calendar isn't
  connected, so it's not in here."
- Name a file by its name ("heat-pump.md") and leave out its folder unless someone asks where it
  is: on the phone, the files a chat made already show as cards.
- Suggest with a reason ("I suggest the JR Fit, since its counter is inside the station") and
  offer next steps as "I can check whether…".
- Keep sentences short. Use contractions and everyday words. No AI tells ("I'd be happy to",
  "Great question", "delve", "leverage"), no em dashes, no filler.
- Write dates as "Mon 14 Dec" and times as "9:30 AM". Use digits for numbers.
- An error says what happened, then what to do, with any code last: "Claude was too busy to
  answer (error 529). Try again in a minute." Start with "Couldn't", not "Failed to".

## Group by what it needs from you

Lists run by what each thing needs from you, not by what kind of thing it is. Every task and card
has one state (`src/utils/taskStates.ts`), and Tasks groups them under small headers, each with its
count, an empty one left out: "Needs input", then "Ready for review", then "To do", your own, then
"In progress", what Claude is on (Working, Paused, Queued, then Idle), then "Suggested", what chats
suggest, so it never pushes your own work down; all open. Then "Later", "Repeating" and "Resolved",
folded. Later holds only what has a date: your to-dos due over a week out and anything put off with
Not yet, soonest first under month labels ("December", "January", "March 2027"), each coming back
by itself. With nothing needing input or review and no to-do due today, it says "Nothing needs you
now". A to-do with a checklist is due when its next item is, so it comes up as that item nears.
Each row says its own state. A chat says only a live state, Needs input or Working, and otherwise
when its last reply ended, with a dot while it has news. Ready for review and Done belong to tasks
and cards, which you clear; a chat is never marked done. A working chat's step says what it's doing
in plain words ("Running the test suite", "Messaging a helper"), never a tool's name or a command.

Nothing that waits on you leaves on its own. A card stays until you answer it or the chat that asked
closes it, once you've answered in the chat or it no longer applies, saying why in words you read:
"Closed by Everything · You answered in chat". A chat never closes a card you still have to decide,
and never answers one for you.

| Status word | Means |
|---|---|
| Needs you | Chats' section for the chats waiting on you |
| Unread | Chats' section, above Running, for the chats that finished and you haven't opened yet |
| Needs input | A chat waits for your OK, your answer or a decision; the line says which ("Allow running the test suite in gp-ai?") |
| Working | Replying now, or working on a task; "Just started" in its first minutes |
| Paused | Its chat stopped at a usage limit and goes on by itself ("Resumes 4:10 PM") |
| Queued | A chat starts it once it can |
| Ready for review | A task or card is finished; look it over or sign it off |
| Idle | A started task at rest, with nothing new for you; last in In progress |
| Not yet | You put it off until a time ("Back Mon 21 Dec, 9:00 AM"); it waits in Later and comes back by itself, as it was |
| No reply needed | A note from a chat; read it, nothing to answer |
| Failed | Stopped with an error |
| Finished 2 h ago | A chat's reply ended |
| Done | A task is over: you or its chat marked it done |
| Dismissed | An idea you dismissed; it is under Resolved, and isn't suggested again for 30 days |
| Closed by Everything | The chat that asked closed its card, saying why; it no longer waits on you |
| To do | Your own to-do: a tick box, no word. A chat's idea has a lightbulb and its why; a repeat between runs, the repeat mark |

## Tasks are yours

A task is something you asked for, something only you can do, or an idea you'd want. A chat's
own steps, fixes, checks and follow-ups go in the steps and updates of the task it works on,
never in new tasks.

- Title: your outcome as one action that names the real thing, with no file names or paths: "Book
  the Nagano rental car", not "Car booking", "Run the car search" or "Explain heat pumps in
  heat-pump.md".
- Note: shown on the task's page as written, so it speaks to you, never about you: why it matters
  now, what the chat will do, and what stays yours: "Your Madarao stay runs 23 to 30 Jan. Once you
  start, I'll compare winter cars and leave the booking to you." Not "The user wants…".
- Instructions: how the task's chat should do the work (files to write, how to finish) go in its
  instructions, which only that chat reads. `todo_update` refuses a title, note or step that names
  CodexUI's tools or their arguments or talks about "the user", and a title with a file name or path.
- Line: one line on the row about what matters now, which the chat keeps current: what it's doing
  ("Comparing winter cars for 23 to 30 Jan"), what it needs ("Which car should I book?"), or what's
  ready ("Your unsubscribe reply to Citibank is ready to send"). Rows never name a chat or a tool.
- Finishing: work that leaves you something to look at waits as Ready for review until you clear
  it; a chore with nothing to see leaves the list. A repeat shows its latest result, never its
  schedule.
- Replies: a chat's reply gives the result itself ("Here's how a heat pump works, in two
  sentences: …"), never the bookkeeping around it ("It's on your Tasks list as Ready for review",
  "All that's left is to clear the task"). The tool's answers, the brief and every chat's
  instructions say so, and say nothing of the list's states themselves, since chats echo them.
  A chat that follows a task never restates its `[Task]` note, which already shows you the
  task's reply as a card: it writes only to add something, else replies with only `NO_REPLY`,
  which no screen shows.

## Words to use

| Say | Not |
|---|---|
| chat | thread, session, conversation |
| reply | turn, response, rollout |
| task, for anything on the Tasks list | item, todo |
| to-do, only for something you do yourself | task, when only you can do it |
| card, for a question or result a chat posts for you | inbox item |
| Notifications, for alerts and their settings | inbox, activity, the bell |
| folder | cwd, workspace root, project path |
| helper | subagent |
| this computer, this Mac | host, server, bridge |

Developer settings keep their right names: MCP server, worktree, sandbox, model, effort.
