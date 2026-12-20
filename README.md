# CodexUI

**Your own Codex workspace, available from any browser.**

Run CodexUI on a Mac, Mac Mini, or Linux server. Then open it from your phone,
tablet, or laptop to work with the files and projects that stay on that machine.

![CodexUI on a desktop browser](docs/screenshots/overview.jpg)

<p align="center">
  <img src="docs/screenshots/overview-mobile.jpg" width="340" alt="CodexUI on a mobile browser">
</p>

## What is CodexUI?

[Codex](https://developers.openai.com/codex/) is OpenAI's coding agent. It can
read a project, edit files, run commands, explain code, and help finish longer
tasks.

CodexUI gives that agent a friendly web interface. Instead of sitting in front
of the host computer, you can leave Codex running there and use it through a
browser from somewhere else.

This is especially useful with an always-on Mac Mini:

```text
Phone, tablet, or laptop
          ↓
     secure browser login
          ↓
Mac Mini running CodexUI
          ↓
projects and files on the Mac Mini
```

Your projects and Codex login remain on the host. CodexUI does not upload a copy
of your computer to this repository.

## What can it do?

- **Chat with Codex from anywhere.** Start a task on a laptop and check it from
  your phone.
- **Work across projects.** The chat list leads with the chats that need you
  and the ones running now, then your pinned and latest chats; the rest stay in
  their folders. Search finds old conversations.
- **Show the work as it happens.** Follow plans, tool calls, terminal commands,
  file changes, approvals, and results in real time.
- **Handle long conversations.** Older messages load as you scroll without
  making the whole page heavy.
- **Use Codex tools.** Browse installed skills, MCP connections, and plugins,
  then mention files, chats, or plugins directly in a message.
- **Repeat tasks on a schedule.** Ask a chat, or use a task's Repeat control,
  to run it again every day, weekday, week or hour, in its own chat or a new
  one each time; a channel can check in on its tasks too. See the
  [Schedules guide](documentation/SCHEDULES.md).
- **Get notified.** Browser push notifications, or optional Telegram alerts,
  when work finishes or needs you, set in Settings → Notifications. Quiet hours
  hold alerts overnight for one summary while questions and approvals still
  come through, and a morning brief says what needs you when they end.
- **Answer chats from Tasks.** Chats post decisions, reviews with proof and
  FYIs as cards, listed in Tasks with your to-dos and the tasks chats suggest,
  started or running; your answer goes back to the chat that asked. Chats
  lists your chats, those that need you first. See the
  [Inbox guide](documentation/INBOX.md).
- **Let a chat follow the tasks it suggests.** Once you start one, the chat
  that suggested it hears when the task's chat finishes, checks the result and
  reports back, without a second alert. See
  [Task follow-ups](documentation/INBOX.md#task-follow-ups).
- **Give each topic a channel.** A channel is a Claude chat that knows the
  topic's purpose, starts tasks for the work you ask for, sends your
  follow-ups to them and reports back. See the
  [Channels guide](documentation/CHANNELS.md).
- **Use voice and attachments.** Dictate a prompt or attach local files and
  images.
- **Keep a draft in each chat.** Switch between chats without losing unsent
  text, mentions, attachments, plugins, skills, or response annotations. Drafts
  intentionally clear when the page is refreshed.
- **Work comfortably on mobile.** Phones get Claude Duet's tabs: Chat (the
  current channel's conversation), Tasks, and Chats (every chat, its folders
  and tools). A chat or a started task opens full screen with a back button.
- **Choose how Codex thinks.** Pick the model and reasoning effort for each
  chat.
- **Use Claude Code too.** Start Claude chats from the same composer, with
  the same conversation view, steering, questions, review cards, search, pins,
  goals and notifications. They are ordinary Claude Code sessions, so chats
  from the terminal or Remote Control appear here as well.
- **Use OpenCode models too.** Chat with any model you connect in OpenCode,
  such as DeepSeek, and see what each chat costs.

## Claude Code chats

CodexUI can also run [Claude Code](https://code.claude.com/docs) chats. Install
the Claude CLI on the host and sign in once:

```bash
claude auth login
```

Pick a Claude model in the composer to start a Claude chat. Each chat keeps its
provider: Claude chats offer Claude models, effort levels and skills, and Codex
chats offer Codex ones. Claude chats run with Claude Code's
`bypassPermissions` mode, matching the full-access Codex setup, and are stored
by Claude Code itself under `~/.claude/projects`, so the CLI can resume them
too. The sidebar lists interactive Claude sessions and the ones started here,
not other tools' headless runs.

Claude chats can control native macOS apps and Chrome through the same OpenAI
Computer Use service used by Codex. Install and enable Codex's bundled Computer
Use plugin, install the ChatGPT Chrome extension for Chrome control, then add
this to the private CodexUI environment file:

```bash
CODEXUI_CLAUDE_COMPUTER_USE_MCP_FILE=auto
```

CodexUI loads only the plugin's `cua_repl` server and gives it to every Claude
chat. Claude Code cannot send the Codex turn metadata that the plugin's Chrome
surface requires, so CodexUI starts the server through a small relay
(`src/server/cuaRelay.ts`) that adds the chat's session and current turn to each
call. Chrome control then works whichever Claude account is active. Claude Code's
own Claude in Chrome integration is turned off while the relay is available, so
Claude has one Chrome driver; without the relay it falls back to Claude in Chrome,
which needs the extension signed in to the active Claude account. As in Codex, the
plugin's browser safety checks may send visited site addresses to OpenAI. By default it asks before each
control call; "Allow for this chat" approves the rest of that chat until CodexUI
restarts. To give Claude chats full, unattended control of the Mac, also set:

```bash
CODEXUI_CLAUDE_COMPUTER_USE_APPROVAL=never
```

Use `never` only on a machine you are happy for any Claude chat to drive, since
anyone who can send a Claude chat message can then operate its apps. If the
plugin is missing or its configuration is invalid, Claude chats still start,
without Mac control, and the server log says why. Restart CodexUI to apply these
settings to new Claude runners.

On macOS, Claude Code keeps its sign-in in the login keychain, which a
LaunchDaemon cannot read. If CodexUI runs as a LaunchDaemon, also install the
[Claude host LaunchAgent](deployment/macos/com.codexui.claude-host.plist.example)
and set `CODEXUI_CLAUDE_HOST_SOCKET` in the private env file. The host only
starts the Claude CLI and supported account-management commands, and listens
on a socket readable only by that user.

### Save and switch Claude accounts

Install [claude-swap](https://github.com/realiti4/claude-swap) on the host:

```bash
uv tool install claude-swap
```

In **Tools → Accounts**, choose **Save current login**, then **Add another
account**. Sign into the next Claude account in the opened browser tab and paste
its authorization code into CodexUI. Each completed login is saved automatically.
Use a private browser window or another browser profile to select a different
Claude account. Repeat for the other accounts; use **Add another account** rather
than signing out, because signing out revokes that login's refresh token.

The **Active Claude account** selector changes the default login for all Claude
chats on this host. Chats remain in the same local Claude Code transcript folder
and keep their history and project access. This does not combine or transfer
Claude website chats. Separate simultaneous account logins require separate
profiles; this feature deliberately uses one shared default login.

Remove a saved login under **Manage saved accounts → Remove → Confirm remove**.
This removes it from rotation without deleting local chats or signing out the
current login.

Choose **Disable auto** to keep a saved account out of automatic switching, or
**Enable auto** to return it to rotation. A disabled account remains available
for an intentional manual selection and is never chosen by claude-swap's
automatic strategies.

**Auto switch** defaults to 90% used. CodexUI asks claude-swap for account state
once a minute, shared across tabs and refresh clicks. claude-swap decides when
to contact Anthropic using its persistent adaptive poll plan, jitter, cache and
429 backoff. The active usage card reuses the same measurements instead of
calling Anthropic again. Account add/remove/switch actions refresh the account
inventory. Cached usage stays visible during cooldowns, and claude-swap makes
the final switch decision from decision-grade usage.

The switcher checks the cached result after replies finish. It waits until every
live local Claude Code session—including terminal and Remote Control work—is
idle, closes CodexUI's idle Claude processes, then lets claude-swap select an
available account. CodexUI reads Claude Code's live session registry, so Remote
Control replies stay marked as running here while they are busy or waiting for
input. A manual selection takes priority and holds for at least five minutes. If
every account is unavailable, the UI says so. Failed replies are never
automatically replayed, except when Claude returns its explicit session-limit
error. CodexUI then selects the enabled account with the most available quota,
even one past the Auto switch threshold, and switches at once, without waiting for other Claude work such as background
tasks: every Claude process shares the exhausted login, so waiting cannot help.
Only an in-progress Claude sign-in delays the switch. The same immediate switch
happens when fresh usage shows the active account at 100%, even if no reply has
failed yet, such as while a chat only runs background tasks. Idle Claude processes
restart on the new login; busy ones keep running and take up the new login soon
after, so a limit they hit later is the new account's. Only a limit within a
minute of the switch is still blamed on the account before it. CodexUI then
sends a continue message in the same chat, which its page shows with Claude's
limit notice as one quiet line. Accounts that fail during that recovery are skipped
for the rest of its retry chain. A window past its reset time counts as empty
even before claude-swap reads it again.

When no account has room, the chat waits, and the service log says when it
stopped, on which account, and why no other could take over. Once a minute
CodexUI checks again and continues the chat on the first account with room,
switching to it even while other Claude work runs. The account the chat stopped
on counts again only after a reading taken since the stop, or once one of its
windows has reset. Existing idle terminal or Remote Control
processes may observe the new shared login shortly after a switch; CodexUI does
not stop them.

Credentials stay with claude-swap and the local Claude CLI. The browser receives
only account names, usage, and switching settings. On macOS, both CLI tools run
through the login-session Claude host when configured. Settings are stored in
`CODEX_HOME/codexui-claude-accounts.json`. `CODEXUI_CSWAP_PATH` can override the
executable. Private `CLAUDE_CONFIG_DIR` profiles do not auto-discover claude-swap,
so verification cannot change the real login.

## OpenCode chats

CodexUI can also run [OpenCode](https://opencode.ai) chats, with any model you
connect in OpenCode, such as DeepSeek. Install the OpenCode app (version 2) on
the host and leave its background service running; CodexUI finds it by itself
(`opencode service status` shows it). Models of every provider connected in
OpenCode appear in the composer's model picker, and you can connect more
providers from CodexUI: Settings, then OpenCode, then Model providers. OpenCode keeps the
keys; CodexUI never stores them.

OpenCode chats are ordinary OpenCode sessions, so chats from the OpenCode app
show here too. They run without asking for permission first, like Claude chats,
and show what each chat has cost so far.

To give OpenCode chats CodexUI's own tools (tasks and inbox cards), load the
plugin in `opencode-plugin/codexui` from OpenCode's global `opencode.json`,
pointing `url` at CodexUI on the same computer:

```json
"plugins": [{ "package": "/path/to/codexui/opencode-plugin/codexui", "options": { "url": "http://127.0.0.1:5999" } }]
```

Chats started in the OpenCode app get those tools as well.

## Is it only for Mac?

No. CodexUI is built with Node.js and can run on macOS or a Linux server.

macOS—especially an always-on Mac Mini—is the best-documented setup in this
repository. Linux uses the same build and start commands, but you will need to
choose your own service manager, such as `systemd`. Windows is not currently a
documented server setup here.

Any device with a modern browser can be the screen: Mac, Windows, iPhone, iPad,
Android, or Linux.

## Try it locally on a Mac

You need:

- Node.js 18 or newer
- npm, which comes with Node.js
- the OpenAI Codex CLI
- a ChatGPT account with Codex access, or an OpenAI API key

Install Codex and sign in:

```bash
npm install --global @openai/codex
codex login
```

`codex login` opens the official browser sign-in flow. Each macOS user should
sign in separately if several people share one Mac.

Download and start CodexUI:

```bash
git clone https://github.com/jothamgoh/codexui-patched.git
cd codexui-patched
npm ci
npm test
npm run build
node dist-cli/index.js --port 5999
```

Then open [http://localhost:5999](http://localhost:5999).

> [!NOTE]
> Install this version from GitHub. The npm package named `codexapp` is a
> separate project and does not contain the changes in this repository.

## Turn a Mac Mini into an always-on Codex host

The local test above stops when you close Terminal. To keep CodexUI running
after logout or restart:

1. Give the Mac user its own Codex login and project folders.
2. Copy [`.env.example`](.env.example) to `~/.config/codexui/.env`.
3. Put private settings in that file and keep it readable only by that user.
4. Build CodexUI with `npm ci`, `npm test`, and `npm run build`.
5. Start from the provided
   [macOS service template](deployment/macos/com.codexui.user.plist.example),
   replacing `USER`, the checkout path, port, and service name.
6. Prepare the
   [one-shot restart template](deployment/macos/restart-codexui.command.example)
   in private local config if you want an independently running Terminal to
   restart and check the service.
7. Put the public address behind Cloudflare Access or another secure login.

Create the private settings file:

```bash
mkdir -p ~/.config/codexui
cp .env.example ~/.config/codexui/.env
chmod 700 ~/.config/codexui
chmod 600 ~/.config/codexui/.env
```

The service template deliberately contains no passwords or API keys. Read
[`SECURITY.md`](SECURITY.md) before making the site reachable outside your home
network.

To prepare the one-shot restart command, copy the public template outside the
repository, replace its service label and health-check port, and restrict it to
your account:

```bash
cp deployment/macos/restart-codexui.command.example \
  ~/.config/codexui/restart-once.command
chmod 700 ~/.config/codexui/restart-once.command
```

After a successful build, open that command in a separate Terminal process:

```bash
open -a Terminal ~/.config/codexui/restart-once.command
```

This intentionally performs one restart and one delayed health check. It does
not create a scheduled job or retry loop. Running it from a CodexUI-hosted chat
will disconnect that chat briefly, so only do so when the disconnect is
explicitly authorized.

## Run it on a Linux server

The install and build commands are the same:

```bash
git clone https://github.com/jothamgoh/codexui-patched.git
cd codexui-patched
npm ci
npm test
npm run build
codex login
node dist-cli/index.js --no-open-browser --port 5999
```

For a server without a convenient local browser, Codex also supports its
official device/browser authentication flows. After the first test, run the
process with `systemd` or another service manager so it starts after a reboot.

Do not open port `5999` directly to the internet. Put it behind an authenticated
gateway and HTTPS.

## Use it from a phone or another computer

CodexUI is a website, so there is no separate mobile app to install.

- On the same trusted network, start CodexUI with `--host 0.0.0.0`, which
  needs its password, and open the host's private address and port. By
  default it listens only on the host itself.
- Away from home, open the hostname protected by your authenticated gateway.
- On iPhone or Android, you can add the page to the home screen for app-like
  access.
- Allow browser notifications if you want completion alerts.

The host computer must stay awake and CodexUI must stay running.

## One Mac, several people

Use a separate macOS account for each person. Give each account its own:

- Codex login and `~/.codex` folder
- CodexUI checkout and private `.env`
- project folders
- service name, port, and public hostname
- browser profile and connected services

This prevents one person's chats, files, browser sessions, Gmail connections,
skills, and repeating tasks from silently appearing in another person's setup.
Sharing the same Homebrew installation is normally fine; the personal data
above is what needs to remain separate.

## Everyday shortcuts

`Cmd` is the Command key on a Mac. Use `Ctrl` for the equivalent shortcuts on
Windows or Linux where shown.

| What you want to do | Shortcut |
|---|---|
| Search chats | `Cmd K` / `Ctrl K` |
| Show or hide the sidebar | `Cmd B` / `Ctrl B` |
| Open the Activity Center | `Cmd J` |
| Start or stop dictation | `Cmd U` |
| Open visible chat 1–9 | `Cmd 1` … `Cmd 9` / `Ctrl 1` … `Ctrl 9` |
| Move a focused chat or project | `Option ↑` / `Option ↓` |
| Send a message | `Enter` |
| Add a new line | `Shift Enter` |
| Close a menu or dialog | `Esc` |

Type `@` to find plugins, chats, and files. Type `/` to find commands and
skills.

## Private settings

Common settings in `~/.config/codexui/.env` include:

- the default reasoning effort
- the public address used in notification links, which browsers may also use
  to reach CodexUI
- other host names that reach CodexUI in a browser (`CODEXUI_ALLOWED_HOSTS`)
- optional Telegram notification details
- browser push notification keys and state
- a custom Codex location or command

Keep real credentials outside the Git repository. Never commit a populated
`.env`, `auth.json`, OAuth token, browser profile, API key, or notification key.

## Updating

```bash
git pull --ff-only
npm ci
npm test
npm run build
```

Restart the background service only after the tests and build succeed. Do not
invoke `launchctl kickstart` directly from a chat running through that same
CodexUI process. On macOS, the separately opened one-shot Terminal command
described above can perform the restart when the disconnect is explicitly
authorized.

## Important security note

CodexUI is powerful because it can control Codex on the host computer. Anyone
who can use your CodexUI can potentially ask Codex to read files, change files,
or run commands with that user's permissions.

CodexUI listens only on the host itself unless you pass `--host`, and it won't
listen on a network, or open its quick tunnel (`--tunnel`), without a password.
It refuses anything another website's page sends it, and browser requests for
host names it doesn't know.

The built-in password is useful for a direct connection, but it is not enough
by itself when CodexUI sits behind a local reverse proxy. For a public hostname,
use Cloudflare Access or an equivalent identity-aware gateway. Never expose the
CodexUI port directly to the public internet.

Read the full [`SECURITY.md`](SECURITY.md) before remote deployment.

## For developers and AI agents

Most users can stop at the sections above. If you want to change CodexUI, start
with:

| File | What it explains |
|---|---|
| [`AGENTS.md`](AGENTS.md) | Rules for coding agents working on this repository |
| [`documentation/WRITING.md`](documentation/WRITING.md) | How the app and its chats word things: plain words, lists ordered by what they need from you |
| [`documentation/app-server-schemas/`](documentation/app-server-schemas/) | Generated Codex app-server protocol types that `src/api/` imports |
| [`.env.example`](.env.example) | Every supported private setting |
| [`SECURITY.md`](SECURITY.md) | The deployment trust boundary |

Development commands:

```bash
npm ci
npm run dev
```

The dev server listens on 127.0.0.1 and has no password, so don't start it with `--host`.

Validation commands:

```bash
npm test
npm run build
```

`npm run test:e2e` runs the browser tests (`tests/*.e2e.mjs`) in about 90 seconds, each on its own frontend-only Vite in a scratch environment, so it is safe from a shell inside a CodexUI chat; it needs Playwright's Chromium (`npx playwright install chromium`), so it stays out of `npm test` and CI.

## Project status and attribution

This is an independently maintained distribution. It began from the
MIT-licensed [`friuns/codexui`](https://github.com/friuns/codexui) codebase. The
original authors and license notice remain in [`LICENSE`](LICENSE).

Issues and focused pull requests are welcome.
