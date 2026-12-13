# Product principles

CodexUI is the user's own Claude, used mostly on a phone and modelled on Claude Duet. It keeps track of the user's world, does work for them, brings them only what needs them, and never buries them. Coding chats on the host stay first-class.

Every change to tasks, cards, channels and chats meets these. When a principle gains a check (code, a guard or a test), name it here.

1. **Claude proposes, the user commits.** A chat may suggest anything. Something lands on the user's list, or goes out in their name, only when they say yes or dictated it themselves.
   - What a chat finds on its own (mail, the morning brief) arrives as a suggestion.
   - Before adding a batch the user didn't list, a chat asks once, with numbered choices.
2. **One row per outcome.** A goal with several steps is one task with a checklist, not a row per step.
3. **Show what matters now.** The Tasks list leads with what needs the user and what's due soon. The rest is folded, findable, and comes back when it's due (`src/utils/tasksView.ts`).
4. **Results, not chatter.** A channel's feed shows results and questions, and bookkeeping folds into the work log. A chat answers a `[Task]` note that adds nothing with `NO_REPLY`, which never shows (`src/utils/silentReplies.ts`, `tests/phoneWords.test.mjs`).
5. **Nothing disappears on its own.** Pending things close only when someone closes them on purpose: the user, or the chat that asked. The close stays visible; a card its chat closed shows under Resolved (`src/server/inboxStore.ts`).
6. **One state, one home.**
   - A result waits as one task, Ready for review.
   - A chat says only Needs you, Working or unread.
   - A channel's chat lives in its channel, not in Chats (`src/utils/chatsView.ts`).
7. **Know the world cheaply.** The first look at a source (mail, calendar) is deep. Later looks cover only what's new since the last one (the morning brief in `src/server/checkIns.ts`, `tests/checkIns.test.mjs`).
8. **The user always gets an answer.** Silence is only for `[Task]` notes. A message that looks meant for another chat gets a reply offering to pass it on (`src/server/channelService.ts`, `tests/channels.test.mjs`).
9. **Plain words, Duet's look, a mic on every text box.** Words follow `documentation/WRITING.md`; the mic is enforced by `tests/dictationFields.test.mjs`.
10. **Never spend, send or delete for the user** without their explicit OK. Suggest it, or post a decision card.
