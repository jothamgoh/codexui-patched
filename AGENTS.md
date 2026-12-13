# AGENTS.md

`npm test` enforces the mechanical rules: no secrets, runtime data, or home-folder paths in tracked files; CI keeps its secret scan; this file and every skill stay short. Claude chats here also get a hook that blocks foreground restarts and killing processes by name. This file holds only what those checks cannot catch.

## Finishing a change

Words in the app and in chats' instructions follow `documentation/WRITING.md`; tasks, cards and channels follow `documentation/PRODUCT.md`.

This repository is public. Unless the user asks for a local-only experiment, take each finished change all the way:

1. Run `npm test`, `npm run build`, and `gitleaks dir --redact .` when Gitleaks is installed.
2. Commit each discrete task on its own, with a message that says what changed.
3. Push `main` to GitHub and check that its Actions run passes.
4. Run the production health check described in `~/.config/codexui/AGENTS.local.md`.

- Machine-specific paths, service labels, ports, domains, and restart commands stay out of the repo, in `~/.config/codexui/AGENTS.local.md`. Read it before any deployment work.
- Production serves `dist/` and `dist-cli/`. A frontend change is live after `npm run build` and a browser refresh. A change to `src/server/`, `src/cli/`, dependencies, env loading, or process configuration also needs a service restart.
- Prove a user-visible change in the running app: `scripts/verify/instance.sh start` runs a scratch instance, and `scripts/verify/session.mjs` drives it with Playwright. Neither touches production.
- "Merge into local main" means merging the worktree's branch into local `main` (`--ff-only`, else `--no-ff`). It never means push.

## Restarting the service

Restart only when the user asks, once, as the last action of the turn. From a Claude chat, run the detached restart script named in `~/.config/codexui/AGENTS.local.md`: it waits for the reply to finish, restarts once, and the chat is continued afterwards. From a Codex chat, open the local one-shot `.command` file in Terminal. Never run `launchctl kickstart -k` in the foreground, because the restart ends any chat CodexUI hosts. Never wrap a restart or health check in `launchctl submit`, KeepAlive, a scheduler, or a retry loop. With neither handoff available, leave the restart to the user.

## Security boundary

CodexUI drives a Codex process that can read and write the host's files, so every HTTP, SSE, and WebSocket client has the local user's authority. Keep direct listeners to localhost, LAN, and private-overlay clients. Put every remotely reachable hostname behind Cloudflare Access or an equivalent gateway, and never expose port 5999 to the internet. The built-in password is not a boundary: requests from loopback (so every reverse proxy) or with a `localhost` Host header skip it. Keep this requirement in deployment docs and templates. Credentials stay in their own per-user stores (Codex auth, OAuth tokens); CodexUI never copies them. A file change the browser asks for (removing a skill, creating a project folder) stays inside roots the server validated, never at a path the browser supplies.

## Claude sign-ins

Saved Claude sign-ins (claude-swap) expire about 30 days after login. If Claude looks signed out while its host runs, check `needsSignIn` in `GET /codex-api/providers/claude/accounts`. Only the user can renew a sign-in, because the sign-in page shows a CAPTCHA: ask them to choose Accounts → Sign in again once no Claude reply is running.
