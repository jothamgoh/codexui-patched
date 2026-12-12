# Inbox cards

Chats post cards to the inbox when they need the user: a decision, a review of
finished work with proof, or an FYI. The user answers in the inbox, from any
device, and the answer goes back to the chat that posted the card as a new
message starting with `[Inbox]`, so the chat carries on.

## Cards

A chat posts a card with the `inbox_post` tool. A card has one of three kinds.

| Kind | Use it for | Answers |
|---|---|---|
| `decision` | A choice only the user can make, with options and a recommendation | Pick an option (or type an answer when there are no options), or reject them all |
| `review` | Finished work that needs sign-off, with proof attached | Approve, request changes (with a comment), or reject |
| `fyi` | News that needs no answer | Got it, with an optional reply |

A card also has a one-line title, a markdown summary, an optional
recommendation, a priority (`urgent`, `high`, `normal` or `low`), and evidence:
absolute paths of files on the CodexUI computer, and http(s) links. The tool
rejects evidence files that do not exist.

One chat can have at most 20 open cards. To change a card, the chat posts a new
one with `replacesItemId`; the old card is marked as replaced.

Cards are not to-dos: `todo_update` keeps things the user does themselves, while
a card asks for an answer that comes back to the chat. To propose new work, a
chat adds a suggested task with `todo_update` instead of posting a card. A chat
the user is talking to right now asks in its reply instead.

## Who gets the tool

- Codex chats started from CodexUI, including voice chats and the new chats
  scheduled tasks start, get `inbox_post` as a dynamic tool with its
  instructions. Codex only accepts dynamic tools when a chat starts, so older
  chats do not have it.
- Claude chats get it from the in-process `codexui` MCP server, next to
  `automation_update` and `todo_update`. Its description carries the
  instructions.
- Project-board chats do not get it. Boards ask through their own Needs you
  questions.

## Alerts

A new decision or review that is not `low` priority alerts the user's devices
the way a chat alert does: Web Push on each device by that device's setting,
and Telegram when it is on. The title says what is needed and names the chat
("Decision needed · Dark mode", "Ready for review · …"), the body is the card's
title, and the push opens the card at `/#/?activity=all&card=<id>`. Telegram
gets the title and the link only. FYIs and `low` cards wait in the inbox
without a push.

Quiet hours do not hold card alerts back: a card asks for an answer, so like a
question or an approval it alerts at once.

Answering a card sends no push. The chat's reply to the answer alerts as any
finished reply does.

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
  were given, separated by a blank line. `parseInboxReplies` in
  `src/utils/inbox.ts` reads them back for display.
- A failed send is retried every 30 seconds and after the chat's next reply.
  After 5 failures the answer is marked `failed` until the user retries it.
- A plain "Got it" on an FYI sends nothing.
- Answers survive a restart: the server retries waiting answers within 30
  seconds of starting.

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
