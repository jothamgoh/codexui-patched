---
name: "codex-app-parity"
description: "Use when implementing or changing user-visible behavior or UI in this repository: check how the Codex desktop app does it before coding."
---

# Codex app parity

The Codex desktop app is the reference for user-visible behavior. Compare first, then implement.

## Find the desktop app's behavior

`scripts/codex-app-bundle.mjs` reads the installed app's bundle in place: Codex.app, or else the Codex webview inside ChatGPT.app.

- `node scripts/codex-app-bundle.mjs info` prints which app and version you are reading.
- `node scripts/codex-app-bundle.mjs search "<label or key>" [--in webview/assets/locales] [--context 300]` prints every match with the code around it.
- `node scripts/codex-app-bundle.mjs extract` unpacks the renderer and main-process files for other tools.

Start from a visible label: search the locale files for its text to get the i18n key, search the key to find the component, then trace its hooks, API calls, and event handlers. Search `.vite/build` for main-process proxying or IPC. For shortcuts, search `CmdOrCtrl+`, `keydown`, or the key name. Minified names and chunk file names change with every app build, so never record them as facts.

## Build a parity checklist before coding

Restate the behavior, then list what the desktop app does for each of: the data fields the UI uses; realtime events and state transitions; what shows collapsed and expanded; copy and status wording; interaction (expand and collapse, click and keyboard); and when elements appear or disappear. If there is no exact equivalent, use the closest pattern.

## Implement, prove, and report

- Prefer the desktop app's behavior over new design. Keep deviations few, and give each a short reason.
- This applies to behavior and UX, not only styling, and to bug fixes that change what the user sees.
- Prove the result in the running app (`scripts/verify/instance.sh start`, then drive it with `scripts/verify/session.mjs`), on desktop and touch layouts. Chromium emulation does not prove iPhone Safari behavior.
- In the final reply, say what you inspected in the desktop app, which checklist items match, and each deviation. If the app could not be inspected or has no equivalent, say so and follow the repository's existing patterns.
- Never read or write the desktop app's private state files, such as its global-state snapshot or automation files: the app can overwrite CodexUI's values, or run a task twice.
