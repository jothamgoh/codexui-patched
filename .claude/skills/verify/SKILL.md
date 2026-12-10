---
name: verify
description: Drive the real CodexUI web app (Vue SPA + Express bridge + codex app-server) in an isolated dev instance with Playwright, and capture screenshot and side-effect proof. Use to prove a UI or bridge change works the way a user would see it, to reproduce a UI bug, or whenever someone asks to run, screenshot, or verify CodexUI.
---

# Verify CodexUI

Drive a scratch dev copy of CodexUI the way a user would, and keep screenshot and side-effect
proof. The feature map in [`features/README.md`](features/README.md) lists every entry point for
each feature. Read the file for the feature you changed: a proof that covers one entry point is
incomplete if the map lists others.

## Launch, check, stop

```bash
.claude/skills/verify/scripts/instance.sh start               # UI-only: nobody signed in
.claude/skills/verify/scripts/instance.sh start --live-auth   # copies the Codex login so chats really run
.claude/skills/verify/scripts/instance.sh doctor              # read-only report; run it first when anything looks wrong
.claude/skills/verify/scripts/instance.sh stop                # after every run, failed ones too
```

- Use UI-only for layout, dialogs, settings, boards, scheduled tasks, and anything else that
  does not need a model reply. Use `--live-auth` only when a chat must really run: each message
  spends the user's Codex quota, so choose `Low` effort and short prompts.
- Claude chats are always signed out here. Verify Claude backend changes with
  `npm run test:claude-backend`.
- Frontend edits hot-reload. Edits under `src/server/` need `stop` and `start` again.
- If `stop` warns that the scratch login was refreshed, pass the warning on to the user.

## Drive

Save each scenario as `output/verify/<YYYYMMDD-HHMMSS>-<feature>/scenario.mjs` and run it from
the repo root with `node`:

```js
import assert from 'node:assert/strict'
import { openSession } from '../../../.claude/skills/verify/scripts/session.mjs'
const s = await openSession({ run: '20261008-000835-scheduled-task' /*, mobile: true, engine: 'webkit' */ })
const { page } = s
try {
  await s.go('/scheduled')                       // hash route: opens /#/scheduled
  await page.getByRole('button', { name: 'New task' }).click()
  await s.shot('01-dialog')                      // writes output/verify/<run>/01-dialog.png
  s.note('PASS ...')                             // appended to log.txt
} catch (e) { await s.shot('failure'); await s.snapshot('failure'); throw e }
finally { await s.close() }                      // writes log.txt with browser errors
```

- Follow the real user path through visible controls. Do not call internal setters or post to
  `/codex-api/*` to skip the UI.
- Use role and accessible-name locators. When a name is unknown, call `await s.snapshot('x')`
  and read `output/verify/<run>/x.aria.yml`.
- The user mostly works on a phone. For layout or touch changes, run the scenario again with
  `{ mobile: true }`, and with `engine: 'webkit'` when Safari behavior matters.
- The session aborts requests to production, to other origins, and to the sign-out and
  rate-limit-reset endpoints, and lists each one in `log.txt`.

## Evidence

- Take a screenshot before and after each action that matters, then reload to prove the change
  persisted. View screenshots with the Read tool and report their paths.
- Check side effects in the scratch home as well as on screen: for example
  `codexui-automations.json`, `codexui-project-boards.json`, `codexui-pinned-threads.json`, and
  `sessions/**/rollout-*.jsonl` under `$VERIFY_DIR/codex-home` (default
  `$TMPDIR/codexui-verify/codex-home`).
- Report every `pageerror` in `log.txt`. A 502 from Skills Hub's external fetch is expected.
- When a path needs `--live-auth` and you ran UI-only, report it as skipped, not as verified.
