# Product principles

CodexUI is the user's own Claude, used mostly on a phone and modelled on Claude Duet. It keeps track of the user's world, does work for them, brings them only what needs them, and never buries them. Coding chats on the host stay first-class.

Every change to tasks, cards, channels and chats meets these. When a principle gains a check (code, a guard or a test), name it here.

1. **Proactive, with judgment.** A chat acts on its own where the user would clearly want it and it's easy to undo, and asks only when it must. Judge what each thing is:
   - Clearly needed and time-bound (a deadline, a payment, a booking at risk, a reply owed): add it as the user's own to-do.
   - Several serving one goal: group them into one task with a checklist.
   - Optional, or unclear whether the user wants it: suggest it.
   - A real choice between options, or anything that spends, sends or can't be undone: ask first, always with a recommendation ("I suggest X, since Y"). `inbox_post` refuses a decision card without one (`src/server/inboxTool.ts`, `tests/inbox.test.mjs`).
   - Always: curate (what matters now first), say in one line what was added, make it easy to undo, and never repeat what's already on the list.
2. **One row per outcome.** A goal with several steps is one task with a checklist, not a row per step. On the user's own to-do the steps are their checklist, ticked on its page, each item with its date (`stepsAreChecklist` in `src/utils/inboxTasks.ts`, `tests/tasksView.test.mjs`). A piece of work the user asks for in a chat is one task, tracked by the chat that does it, whose steps are milestones they'd recognise (built, checked, live), never a task per message or step; every chat reads this in the to-do tool's instructions (`MILESTONES_RULE` in `src/server/todoTool.ts`, `tests/todoTool.test.mjs`). Each milestone shows the day it landed beside its result, stamped by the store, and a long project's page shows its open milestones and the latest few done until "Show all" (`mergeSteps` in `src/utils/taskSteps.ts`, `calmSteps` in `src/components/content/tasks/taskSteps.ts`, `tests/taskSteps.test.mjs`).
3. **Show what matters now.** The Tasks list leads with what needs the user: Needs input, Ready for review, then their own To do; then In progress and, in their own group, Suggested. Later, Repeating and Resolved are folded, findable, and come back when due: a checklist when its next item is, anything put off with Not yet at its time (`src/utils/tasksView.ts`, `tests/tasksView.test.mjs`).
   - Each task and card has exactly one state, worked out, never stored, in one place the app and the server share, so rows, pages, dots and what chats read agree (`src/utils/taskStates.ts`, `tests/taskStates.test.mjs`). A task worked on in a chat takes that chat's live state, so a project worked on for days says Idle while nothing runs (`liveTaskState`, `tests/tasksView.test.mjs`, `tests/taskFollow.test.mjs`).
4. **Results, not chatter.** A channel's feed shows results and questions, and bookkeeping folds into the work log. A chat answers a `[Task]` note that adds nothing with `NO_REPLY`, which never shows (`src/utils/silentReplies.ts`, `tests/phoneWords.test.mjs`).
5. **Nothing disappears on its own.** Pending things close only when someone closes them on purpose: the user, or the chat that asked. The close stays visible; a card its chat closed shows under Resolved (`src/server/inboxStore.ts`), as does an idea the user dismissed. A task put off with Not yet comes back by itself at its time, and deleting a task sends its conversation to Archive (`src/server/taskChatArchive.ts`).
6. **One state, one home.**
   - A result waits as one task, Ready for review.
   - A chat says only Needs input, Working or unread.
   - A channel's chat lives in its channel, and a started task's conversation in its task, not in Chats (`src/utils/chatsView.ts`, `tests/chatsView.test.mjs`).
7. **Know the world cheaply.** The first look at a source (mail, calendar) is deep. Later looks cover only what's new since the last one (the morning brief in `src/server/checkIns.ts`, `tests/checkIns.test.mjs`).
8. **The user always gets an answer.** Silence is only for `[Task]` notes. A message that looks meant for another chat gets a reply offering to pass it on (`src/server/channelService.ts`, `tests/channels.test.mjs`).
9. **Plain words, Duet's look, a mic on every text box.** Words follow `documentation/WRITING.md`; the mic is enforced by `tests/dictationFields.test.mjs`.
10. **Never spend, send or delete for the user** without their explicit OK. Suggest it, or post a decision card. A reply the user owes becomes a draft (`DRAFT_RULE` in `src/server/channelService.ts`, `tests/channels.test.mjs`). The user's standing rules can't loosen this: every channel's instructions say so above them (`STANDING_RULES_INTRO`, `tests/standingRules.test.mjs`).
