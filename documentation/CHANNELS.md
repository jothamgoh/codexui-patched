# Channels

Channels come from Claude Duet: each topic gets its own place for messages,
tasks and files. A channel has a name, an icon, a colour, a purpose ("What
should Claude know about this channel?") and a folder. **Everything** is the
main channel and always exists.

A channel is a Claude chat that knows the channel's purpose and coordinates
the topic's work. It answers quick questions itself, starts a task for real
work the user asks for, sends follow-ups about a started task to that task's
chat, and suggests work nobody asked for. Ordinary chats are not channels and
work as before.

## In the app

On a phone, the Chat tab shows the current channel's chat; the channel's name
in the header, or ☰, opens the channels drawer: Everything, the other
channels, and New channel (icon and colour, name, purpose and folder). Each
channel's ⋯ edits it or deletes it. Tasks shows the current channel's tasks
and the cards its chat and its tasks' chats posted; Everything shows them all.
On a wide screen the sidebar lists the channels above Tasks and the chats.
When a channel cannot open its chat, for example while Claude is signed out,
the Chat tab says why in the server's words and offers Chats (on a wide
screen, a new chat) and Try again.

A channel's chat lives under its channel: it is left out of the chat list, and
a link to it opens the channel.

## The channel's chat

Opening a channel calls `POST /codex-api/channels/<id>/chat`. The first call
makes the channel's chat; later calls return the same chat until it is
archived or deleted, when the next call makes a new one. Two calls at once
make one chat.

- It is always a Claude chat on the default model (the configured default
  when it is a Claude model, else Claude's default), never a Codex chat. It
  starts in the channel's folder and is named after the channel.
- When Claude is signed out or cannot run, the call answers 503 with a
  message for the page, such as "Claude isn't signed in on this CodexUI."
- Renaming a channel renames its chat. A new folder applies to chats started
  later; an existing chat keeps the folder it started in.

The chat's instructions are its system prompt: who it is, the channel's name
and purpose, and how it coordinates the work. The Claude backend reads them at
the start of every reply. When the name or purpose changes, the next reply
starts a new Claude Code process with the new prompt. The prompt is not
recorded in the session (`snapshot: false`), so the change applies to a resumed
chat too. Ordinary chats get no system prompt, as before.

## Tasks in channels

A to-do's `channelId` names its channel; missing or null means Everything only.

- `todo_update` `add` from a channel's chat puts the task in that channel.
  Everything's chat and every other chat add tasks to Everything.
- `POST /codex-api/todos` takes an optional `channelId`, for "Add a task" in a
  channel's Tasks view. It must name an existing channel.
- `todo_update` `list` shows each task's channel by name.
- Deleting a channel keeps its chat, which becomes an ordinary chat, and moves
  its tasks to Everything.

Inbox cards need nothing more: the page maps a card's chat to its channel
through the channel list.

## Starting and messaging tasks

Every chat CodexUI hosts, Claude or Codex, has two more `todo_update`
actions. Codex accepts dynamic tools only when a chat starts, so older Codex
chats do not have them.

- `start` runs a task now: give `todoId`, or the fields `add` takes to create
  the task first. Its chat is always a new Claude chat, in the task's folder,
  else the channel's, else the calling chat's. Its first message is the task's
  brief, as Start task writes it. The chat that starts a task follows it and
  gets its `[Task]` notes; a chat that suggested it before stays linked from
  its page. A task started by an ordinary chat stays in Everything. One reply
  can start at most 3 tasks; past that, `start` refuses and says to suggest
  the rest.
- `message` sends text to a started task's chat through the chat mailbox: it
  waits while that chat replies, retries, and survives a restart. A task
  nobody follows is followed from then on by the chat that messaged it.

A message names its sender on its first line, and the task's chat shows it
apart from what the user typed there:

```text
[From channel “Everything”] Also check whether the policy covers the rental car excess.
[From chat “Fix the build”] Skip the flaky test and rerun.
```

The tool descriptions tell every chat to start a task only for work the user
asked for, and to suggest anything else with `add`.

## Storage and API

Channels live in `$CODEX_HOME/codexui-channels.json` (mode 600, written
atomically). Everything is not saved until it changes; until then it runs in
the folder new chats default to as far as the server knows: the active
project, else the first saved one, else the home folder. Messages on their way
to task chats wait in `$CODEX_HOME/codexui-task-messages.json`. A damaged file
is reported and never overwritten.

| Request | Answer |
|---|---|
| `GET /codex-api/channels` | `{ data: snapshot }` |
| `POST /codex-api/channels` `{ name, icon, color, purpose?, cwd? }` | `{ data: { snapshot, channel } }` |
| `PATCH /codex-api/channels/<id>` with any of those fields | `{ data: snapshot }` |
| `DELETE /codex-api/channels/<id>` | `{ data: snapshot }` |
| `POST /codex-api/channels/<id>/chat` | `{ data: { threadId, snapshot } }` |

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
`src/api/channels.ts`. The server side is `src/server/channelService.ts` with
its store and routes, `src/server/claudeChats.ts` for the chats CodexUI makes,
and `start` and `message` in `src/server/todoTool.ts`. The message format is
`src/utils/taskMessages.ts`. `npm run test:channels` covers it.
